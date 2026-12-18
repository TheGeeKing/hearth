/**
 * Where the system keeps Hearth's secrets, as people there know it. The webview
 * names the system it runs on.
 */
export function credentialStore(agent = navigator.userAgent): string {
  if (/windows/i.test(agent)) return "the Windows Credential Manager";
  if (/linux|x11/i.test(agent)) return "your desktop's keyring (GNOME Keyring or KWallet)";
  return "your system's credential store";
}
