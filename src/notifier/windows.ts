import { spawnSync } from 'node:child_process';
import { hasCommand } from '../platform/exec.js';
import type { Availability, Notification, Notifier, SendResult } from './types.js';

/**
 * Windows toast notifications through Windows PowerShell 5.1 (built in) and the WinRT
 * ToastNotificationManager. Text is passed through environment variables and XML-escaped
 * inside PowerShell, so nothing is interpolated into the script.
 * No action buttons yet (they need a registered app/protocol handler).
 */
const APP_ID = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';

const SCRIPT = `
$ErrorActionPreference = 'Stop'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
function E([string]$s) { [System.Security.SecurityElement]::Escape($s) }
$duration = if ($env:REMIND_URGENT -eq '1') { 'long' } else { 'short' }
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml("<toast duration=""$duration""><visual><binding template=""ToastGeneric""><text>$(E $env:REMIND_T1)</text><text>$(E $env:REMIND_T2)</text><text>$(E $env:REMIND_T3)</text></binding></visual></toast>")
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($env:REMIND_APP_ID).Show($toast)
Write-Output 'shown'
`;

export class WindowsNotifier implements Notifier {
  readonly name = 'windows';

  async available(): Promise<Availability> {
    if (!hasCommand('powershell.exe')) return { ok: false, detail: 'powershell.exe not found' };
    return { ok: true, detail: 'Windows toast notifications (PowerShell)' };
  }

  async send(n: Notification): Promise<SendResult> {
    const lines = n.body.split('\n');
    // Toasts show a title plus two text lines: "Due … · project · branch" and the context.
    const t2 = lines.slice(0, 2).join(' · ');
    const t3 = lines.slice(2).join(' ');
    const r = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT],
      {
        encoding: 'utf8',
        timeout: 20_000,
        windowsHide: true,
        env: {
          ...process.env,
          REMIND_APP_ID: APP_ID,
          REMIND_T1: n.summary,
          REMIND_T2: t2,
          REMIND_T3: t3,
          // Windows toasts are either short (~7 s) or long (~25 s).
          REMIND_URGENT: n.urgency === 'critical' || (n.expireMs ?? 0) > 7000 ? '1' : '0',
        },
      },
    );
    if (r.error) return { ok: false, error: `powershell: ${r.error.message}` };
    if (r.status !== 0 || !(r.stdout ?? '').includes('shown')) {
      return { ok: false, error: `powershell exited ${r.status}: ${(r.stderr ?? '').trim().slice(0, 300)}` };
    }
    return { ok: true, id: `windows-${Date.now()}` };
  }
}
