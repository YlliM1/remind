// remind's own macOS notifier: a tiny background app (Remind.app) so notifications come
// from "remind" instead of Script Editor. macOS asks once to allow it, lists it under
// System Settings → Notifications → remind, and its notifications carry buttons.
//
// `remind setup` compiles this file on the Mac with the Xcode Command Line Tools and
// ad-hoc signs the bundle; nothing is downloaded.
//
// Commands (run as Remind.app/Contents/MacOS/remind-notifier <command>):
//   send       read a notification as JSON on stdin, post it, print its id
//   status     print {"authorization": "...", "alert_style": "..."} as JSON
//   authorize  ask macOS for permission (shows the Allow prompt once)
// With no command (macOS launching the app because a button was clicked) it handles the
// click by running the matching `remind` command, then quits.

import AppKit
import Foundation
import UserNotifications

let center = UNUserNotificationCenter.current()

struct Payload: Decodable {
  struct Action: Decodable {
    let id: String
    let label: String
  }
  let title: String
  let subtitle: String
  let body: String
  let sound: Bool
  let actions: [Action]
  let ids: [Int]
  let node: String
  let cli: String
  let env: [String: String]
}

func printOut(_ s: String) {
  FileHandle.standardOutput.write((s + "\n").data(using: .utf8)!)
}

func die(_ s: String, _ code: Int32 = 1) -> Never {
  FileHandle.standardError.write(("remind-notifier: " + s + "\n").data(using: .utf8)!)
  exit(code)
}

/// Run an asynchronous call and wait for its result (nil on timeout).
func await_<T>(_ seconds: Double, _ body: (@escaping (T) -> Void) -> Void) -> T? {
  let sem = DispatchSemaphore(value: 0)
  let lock = NSLock()
  var result: T?
  body { r in
    lock.lock(); result = r; lock.unlock()
    sem.signal()
  }
  if sem.wait(timeout: .now() + seconds) == .timedOut { return nil }
  lock.lock(); defer { lock.unlock() }
  return result
}

func authorizationName(_ s: UNAuthorizationStatus) -> String {
  switch s {
  case .authorized: return "authorized"
  case .denied: return "denied"
  case .notDetermined: return "not-determined"
  case .provisional: return "provisional"
  case .ephemeral: return "ephemeral"
  @unknown default: return "unknown"
  }
}

func alertStyleName(_ s: UNAlertStyle) -> String {
  switch s {
  case .none: return "none"
  case .banner: return "banner"
  case .alert: return "alert"
  @unknown default: return "unknown"
  }
}

func settings() -> UNNotificationSettings? {
  return await_(10) { done in center.getNotificationSettings { done($0) } }
}

/// Ask for permission. Returns true if allowed. Shows the prompt only the first time.
func requestAuthorization(timeout: Double) -> Bool? {
  let r: (Bool, Error?)? = await_(timeout) { done in
    center.requestAuthorization(options: [.alert, .sound]) { ok, err in done((ok, err)) }
  }
  guard let r else { return nil }
  return r.0
}

// ---------------------------------------------------------------- commands

func cmdStatus() -> Never {
  guard let s = settings() else { die("timed out reading notification settings") }
  printOut("{\"authorization\":\"\(authorizationName(s.authorizationStatus))\",\"alert_style\":\"\(alertStyleName(s.alertStyle))\"}")
  exit(0)
}

func cmdAuthorize() -> Never {
  switch requestAuthorization(timeout: 120) {
  case .some(true): printOut("authorized"); exit(0)
  case .some(false): printOut("denied"); exit(3)
  case .none: printOut("no answer"); exit(2)
  }
}

func categoryId(_ actions: [Payload.Action]) -> String {
  return "remind." + actions.map { "\($0.id)=\($0.label)" }.joined(separator: "|")
}

/// Register the button set for this notification (keeping the ones older notifications use).
func registerCategory(_ actions: [Payload.Action]) -> String? {
  if actions.isEmpty { return nil }
  let id = categoryId(actions)
  let existing: Set<UNNotificationCategory> = await_(10) { done in center.getNotificationCategories { done($0) } } ?? []
  if existing.contains(where: { $0.identifier == id }) { return id }
  let buttons = actions.map { UNNotificationAction(identifier: $0.id, title: $0.label, options: []) }
  let category = UNNotificationCategory(identifier: id, actions: buttons, intentIdentifiers: [], options: [])
  // Keep the set bounded: changing snooze presets creates new categories.
  let kept = existing.filter { $0.identifier != id }.sorted { $0.identifier < $1.identifier }.suffix(15)
  center.setNotificationCategories(Set(kept).union([category]))
  // setNotificationCategories has no completion; wait until the new one is visible.
  for _ in 0..<20 {
    let now: Set<UNNotificationCategory> = await_(5) { done in center.getNotificationCategories { done($0) } } ?? []
    if now.contains(where: { $0.identifier == id }) { break }
    usleep(100_000)
  }
  return id
}

func cmdSend() -> Never {
  let input = FileHandle.standardInput.readDataToEndOfFile()
  let p: Payload
  do { p = try JSONDecoder().decode(Payload.self, from: input) } catch { die("bad input: \(error)") }

  guard let s = settings() else { die("timed out reading notification settings") }
  switch s.authorizationStatus {
  case .denied:
    die("not-allowed: notifications for \"remind\" are turned off (System Settings → Notifications → remind)", 3)
  case .notDetermined:
    // First notification ever: macOS shows the Allow prompt; wait for the answer.
    if requestAuthorization(timeout: 75) != true {
      die("not-allowed: macOS has not been allowed to show notifications from \"remind\" yet (System Settings → Notifications → remind)", 3)
    }
  default: break
  }

  let content = UNMutableNotificationContent()
  content.title = p.title
  content.subtitle = p.subtitle
  content.body = p.body
  content.threadIdentifier = "remind"
  if p.sound { content.sound = .default }
  if let cat = registerCategory(p.actions) { content.categoryIdentifier = cat }
  content.userInfo = ["ids": p.ids, "node": p.node, "cli": p.cli, "env": p.env]

  let id = "remind-\(p.ids.map(String.init).joined(separator: "-"))-\(UUID().uuidString)"
  let request = UNNotificationRequest(identifier: id, content: content, trigger: nil)
  let err: Error?? = await_(15) { done in center.add(request) { done($0) } }
  switch err {
  case .none: die("timed out posting the notification")
  case .some(.some(let e)): die("could not post: \(e.localizedDescription)")
  case .some(.none): printOut(id); exit(0)
  }
}

// ---------------------------------------------------------------- button clicks

struct RunResult {
  let status: Int32
  let out: String
  let err: String
}

func runRemind(_ info: [AnyHashable: Any], _ args: [String]) -> RunResult {
  guard let node = info["node"] as? String, let cli = info["cli"] as? String else {
    return RunResult(status: 127, out: "", err: "notification has no remind command")
  }
  let proc = Process()
  proc.executableURL = URL(fileURLWithPath: node)
  proc.arguments = ["--disable-warning=ExperimentalWarning", cli] + args
  var env = ProcessInfo.processInfo.environment
  for (k, v) in (info["env"] as? [String: String]) ?? [:] { env[k] = v }
  env["REMIND_NODE_BIN"] = node
  // Apps launched by macOS get a bare PATH; resume needs to find the assistant's CLI.
  let home = NSHomeDirectory()
  env["PATH"] = ["\(home)/.local/bin", "/opt/homebrew/bin", "/usr/local/bin", env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin"].joined(separator: ":")
  proc.environment = env
  let out = Pipe(), err = Pipe()
  proc.standardOutput = out
  proc.standardError = err
  do { try proc.run() } catch { return RunResult(status: 127, out: "", err: "\(error)") }
  let o = out.fileHandleForReading.readDataToEndOfFile()
  let e = err.fileHandleForReading.readDataToEndOfFile()
  proc.waitUntilExit()
  return RunResult(status: proc.terminationStatus, out: String(decoding: o, as: UTF8.self), err: String(decoding: e, as: UTF8.self))
}

func firstMatch(_ pattern: String, _ line: String) -> String? {
  guard let re = try? NSRegularExpression(pattern: pattern),
        let m = re.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)),
        m.numberOfRanges > 1, let r = Range(m.range(at: 1), in: line) else { return nil }
  return String(line[r])
}

/// Task titles from the CLI's human output, at most three lines.
func titles(_ out: String, _ pattern: String, _ ids: [Int]) -> String {
  let found = out.split(separator: "\n").compactMap { firstMatch(pattern, String($0)) }
  if found.isEmpty { return ids.map { "#\($0)" }.joined(separator: " ") }
  if found.count > 3 { return (found.prefix(3) + ["+\(found.count - 3) more"]).joined(separator: "\n") }
  return found.joined(separator: "\n")
}

/// Short confirmation ("Marked done"), removed again after a few seconds.
func confirm(_ title: String, _ body: String) {
  let c = UNMutableNotificationContent()
  c.title = title
  c.body = body
  c.threadIdentifier = "remind"
  let id = "remind-confirm-\(UUID().uuidString)"
  _ = await_(10) { done in center.add(UNNotificationRequest(identifier: id, content: c, trigger: nil)) { done($0) } }
  Thread.sleep(forTimeInterval: 4)
  center.removeDeliveredNotifications(withIdentifiers: [id])
}

func handle(_ response: UNNotificationResponse) {
  let info = response.notification.request.content.userInfo
  let ids = (info["ids"] as? [Int]) ?? []
  if ids.isEmpty { return }
  let idArgs = ids.map(String.init)
  let action = response.actionIdentifier

  if action == "resume" {
    let r = runRemind(info, ["resume"] + idArgs)
    if r.status != 0 { confirm("Could not resume", String(r.err.prefix(200))) }
  } else if action == "done" {
    let r = runRemind(info, ["done"] + idArgs)
    if r.status == 0 { confirm("Marked done", titles(r.out, "^Done #[0-9]+ \"(.*)\"$", ids)) }
  } else if action.hasPrefix("snooze:") {
    let preset = String(action.dropFirst("snooze:".count))
    guard firstMatch("^(([0-9]{1,4}[mhdw])|tomorrow)$", preset) != nil else { return }
    let r = runRemind(info, ["snooze"] + idArgs + ["--preset", preset])
    if r.status == 0 {
      let until = r.out.split(separator: "\n").lazy.compactMap { firstMatch(" until (.*) \\(", String($0)) }.first ?? "later"
      confirm("Snoozed until \(until)", titles(r.out, "^Snoozed #[0-9]+ \"(.*)\" until ", ids))
    }
  }
  // Clicking the notification itself (or dismissing it) does nothing.
}

final class AppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
  func applicationWillFinishLaunching(_ notification: Notification) {
    // Must be set before launch finishes, or the click that launched us is lost.
    center.delegate = self
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    // Launched without a click to handle (e.g. opened by hand): don't linger.
    DispatchQueue.main.asyncAfter(deadline: .now() + 20) { NSApp.terminate(nil) }
  }

  func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                              withCompletionHandler completionHandler: @escaping () -> Void) {
    DispatchQueue.global().async {
      handle(response)
      DispatchQueue.main.async {
        completionHandler()
        NSApp.terminate(nil)
      }
    }
  }

  func userNotificationCenter(_ c: UNUserNotificationCenter, willPresent notification: UNNotification,
                              withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
    completionHandler([.banner, .list, .sound])
  }
}

// ---------------------------------------------------------------- main

let delegate = AppDelegate()
switch CommandLine.arguments.dropFirst().first {
case "send": cmdSend()
case "status": cmdStatus()
case "authorize": cmdAuthorize()
default:
  let app = NSApplication.shared
  app.setActivationPolicy(.prohibited)
  app.delegate = delegate
  app.run()
}
