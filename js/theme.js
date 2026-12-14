// Light or dark before the first paint; "auto" follows the system. Set in Einstellungen → Dieses Gerät.
// A plain script, not a module, so it runs before the page is drawn (and no inline script is needed).
function applyTheme(mode = localStorage.getItem('cockpit-theme') || 'auto') {
  const dark = mode === 'dark' || (mode === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]').content = dark ? '#111a25' : '#1b4677';
}
applyTheme();
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme());
addEventListener('beforeprint', () => applyTheme('light')); // paper stays white
addEventListener('afterprint', () => applyTheme());
