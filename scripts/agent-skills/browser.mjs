// Run in a disposable RoomForge demo workspace served by Vite.
export async function checkFailedImport() {
  const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Сохранить')
  const input = document.querySelector('input[type=file][accept*="roomforge"]')
  if (!input || !button) throw Error('Open /?autostart=1 before running the probe')
  async function snapshot() {
    // Capture the Blob synchronously from the normal Save action without writing a download.
    const original = HTMLAnchorElement.prototype.click
    let reading
    HTMLAnchorElement.prototype.click = function () { reading = fetch(this.href).then(r => r.text()) }
    try { button.click() } finally { HTMLAnchorElement.prototype.click = original }
    if (!reading) throw Error('Save did not produce a download')
    return await reading
  }
  const before = await snapshot()
  const transfer = new DataTransfer()
  transfer.items.add(new File(['{'], 'broken.roomforge.json', { type: 'application/json' }))
  input.files = transfer.files
  input.dispatchEvent(new Event('change', { bubbles: true }))
  for (let i = 0; i < 100; i++) {
    await new Promise(resolve => setTimeout(resolve, 50))
    if (document.querySelector('[role=alert]')?.textContent.includes('JSON')) {
      const after = await snapshot()
      if (before !== after) throw Error('Saved project changed after invalid import')
      return { status: 'PASS', bytes: new Blob([before]).size, walls: JSON.parse(before).floor.walls.length }
    }
  }
  throw Error('JSON error banner did not appear')
}
