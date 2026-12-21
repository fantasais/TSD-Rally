import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { deflateSync } from 'node:zlib'

async function installGps(page: Page) {
  await page.addInitScript(() => {
    const watches = new Map<number, { ok: PositionCallback; error: PositionErrorCallback | null }>()
    const retired: PositionCallback[] = []
    let id = 0
    const mock = { watches, retired,
      emit(m: number, accuracy = 4, speed: number | null = 10) {
        const position = { coords: { latitude: 28 + m / 111320, longitude: 77, accuracy, speed }, timestamp: Date.now() } as GeolocationPosition
        for (const watch of [...watches.values()]) watch.ok(position)
      },
      deny() { for (const watch of [...watches.values()]) watch.error?.({ code: 1, message: 'Location denied' } as GeolocationPositionError) }
    }
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
      watchPosition(ok: PositionCallback, error?: PositionErrorCallback) { watches.set(++id, { ok, error: error ?? null }); return id },
      clearWatch(key: number) { const watch = watches.get(key); if (watch) retired.push(watch.ok); watches.delete(key) }
    } })
    ;(window as any).__gps = mock
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as any
  })
  page.on('dialog', dialog => dialog.accept())
}
const emit = (page: Page, m: number, accuracy = 4) => page.evaluate(({ m, accuracy }) => (window as any).__gps.emit(m, accuracy), { m, accuracy })
const watches = (page: Page) => page.evaluate(() => (window as any).__gps.watches.size)
const saved = (page: Page, key = 'tsd:session:v03') => page.evaluate(key => JSON.parse(localStorage.getItem(key)!), key)

test.beforeEach(async ({ page }) => { await installGps(page) })

test('active run survives reload, protects controls, freezes on end and archives/export correctly', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-18T10:00:00+05:30') })
  await page.clock.pauseAt(new Date('2026-12-18T10:00:01+05:30'))
  await page.goto('/')
  await expect.poll(() => watches(page)).toBe(1)
  await page.getByRole('button', { name: 'START NOW', exact: true }).click()
  await emit(page, 0)
  await page.clock.fastForward(1000); await emit(page, 10)
  await expect.poll(async () => (await saved(page, 'tsd:gps:v01')).rawDistanceKm).toBeGreaterThan(0.009)
  await page.getByRole('button', { name: 'TC', exact: true }).click()
  const recorded = await saved(page)
  expect(recorded.tcLogs).toHaveLength(1)
  await page.reload()
  await expect.poll(() => watches(page)).toBe(1)
  await expect(page.getByRole('button', { name: 'START NOW', exact: true })).toBeDisabled()
  expect((await saved(page)).tcLogs).toHaveLength(1)
  expect((await saved(page, 'tsd:gps:v01')).rawDistanceKm).toBeGreaterThan(0.009)
  await page.getByRole('button', { name: 'RALLY', exact: true }).click()
  await emit(page, 10); await page.clock.fastForward(1000); await emit(page, 20)
  await page.getByRole('button', { name: 'END SESSION', exact: true }).click()
  const ended = await saved(page)
  expect(ended.finalResult.distanceKm).toBeGreaterThan(0.019)
  await expect.poll(() => watches(page)).toBe(0)
  await page.evaluate(() => {
    for (const ok of (window as any).__gps.retired) ok({ coords: { latitude: 29, longitude: 77, accuracy: 4, speed: 10 }, timestamp: Date.now() + 1000 })
  })
  await page.clock.fastForward(60_000)
  expect((await saved(page)).finalResult).toEqual(ended.finalResult)
  await page.getByRole('button', { name: 'SETUP', exact: true }).click()
  await page.getByLabel('AVG km/h').first().fill('60')
  expect((await saved(page)).finalResult).toEqual(ended.finalResult)
  await page.getByRole('button', { name: 'RALLY', exact: true }).click()
  await page.getByRole('button', { name: 'NEW SESSION', exact: true }).click()
  expect(await saved(page, 'tsd:archives:v01')).toHaveLength(1)
  await page.getByRole('button', { name: 'SETUP', exact: true }).click()
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'EXPORT BACKUP', exact: true }).click()
  const download = await downloadPromise
  const backup = JSON.parse(await readFile((await download.path())!, 'utf8'))
  expect(backup.archives[0].finalResult).toEqual(ended.finalResult)
  expect(backup.archives[0].tcLogs).toHaveLength(1)
})

test('setup edits affect the next run, stale GPS is visible, permission retry has one watch', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-18T10:00:00+05:30') })
  await page.clock.pauseAt(new Date('2026-12-18T10:00:01+05:30'))
  await page.goto('/')
  await page.getByRole('button', { name: 'START NOW', exact: true }).click()
  await emit(page, 0)
  await page.getByRole('button', { name: 'SETUP', exact: true }).click()
  await page.getByLabel('AVG km/h').first().fill('60')
  expect((await saved(page)).settingsSnapshot.sectors[0].speedKph).toBe(30)
  await page.getByRole('button', { name: 'RALLY', exact: true }).click()
  await expect(page.locator('.target-card strong').first()).toHaveText('30.0')
  await page.clock.fastForward(6000)
  await expect(page.locator('.gps-pill')).toContainText('STALE')
  await expect(page.locator('.target-card strong').nth(1)).toHaveText('—')
  await page.clock.fastForward(6000); await emit(page, 1000)
  await expect(page.getByRole('alert')).toContainText('GPS tracking was interrupted')
  expect((await saved(page, 'tsd:gps:v01')).rawDistanceKm).toBe(0)
  await page.clock.fastForward(1000); await emit(page, 1010)
  expect((await saved(page, 'tsd:gps:v01')).rawDistanceKm).toBeGreaterThan(0.009)
  await page.evaluate(() => (window as any).__gps.deny())
  await expect.poll(() => watches(page)).toBe(0)
  await page.getByRole('button', { name: 'RETRY GPS', exact: true }).click()
  await expect.poll(() => watches(page)).toBe(1)
  expect((await saved(page, 'tsd:gps:v01')).rawDistanceKm).toBeGreaterThan(0.009)
})

test('corrupt settings recover visibly and storage failure prevents destructive reset', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('tsd:settings:v03', '{"sectors":{}}'))
  await page.goto('/')
  await expect(page.getByRole('alert')).toContainText('could not be restored')
  expect(await page.evaluate(() => localStorage.getItem('tsd:settings:v03:recovery'))).toBe('{"sectors":{}}')
  await page.getByRole('button', { name: 'START NOW', exact: true }).click()
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError') } })
  await page.getByRole('button', { name: 'TC', exact: true }).click()
  await expect(page.getByRole('alert').first()).toContainText('only in memory')
  await page.getByRole('button', { name: 'RESET RUN', exact: true }).click()
  await expect(page.getByRole('button', { name: 'END SESSION', exact: true })).toBeVisible()
})

test('latest manual TC correction aligns live distance once and completed controls are read-only', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-18T10:00:00+05:30') })
  await page.clock.pauseAt(new Date('2026-12-18T10:00:01+05:30'))
  await page.goto('/')
  await page.getByRole('button', { name: 'START NOW', exact: true }).click()
  await emit(page, 0)
  await page.clock.fastForward(5000); await emit(page, 50)
  await page.clock.fastForward(5000); await emit(page, 100)
  await page.getByRole('button', { name: 'TC', exact: true }).click()
  await page.getByRole('button', { name: 'CONTROLS', exact: true }).click()
  await page.getByLabel('TC ODO km', { exact: true }).fill('0.090')
  const apply = page.getByRole('button', { name: 'APPLY TC CORRECTION', exact: true })
  await apply.click()
  const corrected = await saved(page)
  expect(corrected.manualOffsetKm).toBeCloseTo(-0.01, 3)
  expect(corrected.tcLogs[0].odoKm).toBeGreaterThan(0.099)
  expect(corrected.tcLogs[0].officialOdoKm).toBe(0.09)
  await apply.click()
  expect((await saved(page)).manualOffsetKm).toBeCloseTo(corrected.manualOffsetKm, 6)
  await page.getByRole('button', { name: 'RALLY', exact: true }).click()
  await page.getByRole('button', { name: 'END SESSION', exact: true }).click()
  expect((await saved(page)).finalResult.distanceKm).toBeCloseTo(0.09, 3)
  await page.getByRole('button', { name: 'CONTROLS', exact: true }).click()
  await expect(apply).toBeDisabled()
})

function makePdf(pages: Array<{ lines?: string[]; image?: { width: number; height: number; rgb: Buffer } }>): Buffer {
  const objects: Buffer[] = []
  const add = (data: string | Buffer) => { objects.push(typeof data === 'string' ? Buffer.from(data) : data); return objects.length }
  add(''); add(''); const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  const pageIds: number[] = []
  for (const page of pages) {
    const pageId = add(''); pageIds.push(pageId)
    let contents: string, resources = `/Font << /F1 ${font} 0 R >>`
    if (page.image) {
      const image = page.image, data = deflateSync(image.rgb)
      const imageId = add(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>\nstream\n`), data, Buffer.from('\nendstream')]))
      resources += ` /XObject << /Im ${imageId} 0 R >>`
      contents = 'q 600 0 0 300 0 450 cm /Im Do Q'
    } else contents = (page.lines ?? []).map((line, i) => `BT /F1 16 Tf 30 ${740 - i * 30} Td (${line.replace(/[()\\]/g, '\\$&')}) Tj ET`).join('\n')
    const stream = Buffer.from(contents), contentId = add(Buffer.concat([Buffer.from(`<< /Length ${stream.length} >>\nstream\n`), stream, Buffer.from('\nendstream')]))
    objects[pageId - 1] = Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << ${resources} >> /Contents ${contentId} 0 R >>`)
  }
  objects[0] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>')
  objects[1] = Buffer.from(`<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`)
  let result = Buffer.from('%PDF-1.4\n'), offsets = [0]
  objects.forEach((object, i) => { offsets.push(result.length); result = Buffer.concat([result, Buffer.from(`${i + 1} 0 obj\n`), object, Buffer.from('\nendobj\n')]) })
  const xref = result.length
  return Buffer.concat([result, Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`)])
}

test('PDF decimal minutes require explicit review, conflicting rows remain visible', async ({ page }) => {
  await page.goto('/')
  await page.locator('input[type=file]').first().setInputFiles({ name: 'time-chart.pdf', mimeType: 'application/pdf', buffer: makePdf([{ lines: ['FROM TO TIME', '0.000 0.500 1.5 MINUTES', '0.500 1.000 00:30'] }]) })
  const confirm = page.getByRole('button', { name: 'CONFIRM & LOAD', exact: true })
  await expect(confirm).toBeVisible()
  await expect(confirm).toBeDisabled()
  await expect(page.getByLabel('Row 1 minutes', { exact: true })).toHaveValue('1')
  await expect(page.getByLabel('Row 1 seconds', { exact: true })).toHaveValue('30')
  await page.getByLabel('Row 1 end ODO').fill('0.5')
  await expect(confirm).toBeDisabled()
  await page.getByRole('checkbox', { name: 'I checked every row against the original' }).check()
  await confirm.click()
  const settings = await saved(page, 'tsd:settings:v03')
  expect(settings.sectors[0].sourceDurationSeconds).toBe(90)
  await page.locator('input[type=file]').first().setInputFiles({ name: 'conflict.pdf', mimeType: 'application/pdf', buffer: makePdf([{ lines: ['0.000 5.000 30', '0.000 5.000 60'] }]) })
  await expect(page.locator('.ocr-review-row')).toHaveCount(2)
  await expect(confirm).toBeDisabled()
  await page.getByRole('button', { name: 'Remove row 2', exact: true }).click()
  await page.getByRole('checkbox', { name: 'I checked every row against the original' }).check()
  await expect(confirm).toBeEnabled()
})

test('hybrid PDF reads scanned pages after text pages, and image OCR can be cancelled', async ({ page }) => {
  test.setTimeout(120000)
  await page.goto('/')
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 1000; canvas.height = 400
    const ctx = canvas.getContext('2d')!; ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 1000, 400); ctx.fillStyle = '#000'; ctx.font = '32px Arial'
    ctx.fillText('FROM', 40, 80); ctx.fillText('TO', 380, 80); ctx.fillText('SPEED', 700, 80)
    ctx.fillText('5.000', 40, 180); ctx.fillText('10.000', 380, 180); ctx.fillText('40', 700, 180)
    const pixels = ctx.getImageData(0, 0, 1000, 400).data, rgb: number[] = []
    for (let i = 0; i < pixels.length; i += 4) rgb.push(pixels[i], pixels[i + 1], pixels[i + 2])
    return { width: 1000, height: 400, rgb, png: canvas.toDataURL().split(',')[1] }
  })
  await page.locator('input[type=file]').first().setInputFiles({ name: 'hybrid.pdf', mimeType: 'application/pdf', buffer: makePdf([{ lines: ['0.000 5.000 30'] }, { image: { ...image, rgb: Buffer.from(image.rgb) } }]) })
  await expect(page.locator('.ocr-review, .ocr-error').first()).toBeVisible({ timeout: 90000 })
  if (await page.locator('.ocr-error').isVisible()) throw new Error(await page.locator('.ocr-error').innerText())
  await expect(page.locator('.ocr-review-row')).toHaveCount(2)
  await expect(page.getByLabel('Row 2 end ODO')).toHaveValue('10')
  await page.getByRole('button', { name: 'CANCEL', exact: true }).click()
  await page.locator('input[type=file]').first().setInputFiles({ name: 'cancel.png', mimeType: 'image/png', buffer: Buffer.from(image.png, 'base64') })
  await page.getByRole('button', { name: 'CANCEL IMPORT', exact: true }).click()
  await expect(page.getByRole('button', { name: 'IMPORT CHART', exact: true })).toBeEnabled()
  await expect(page.locator('.ocr-review-row')).toHaveCount(0)
})

test('installed production bundle reloads and imports PDF and photo charts offline', async ({ page, context }) => {
  test.skip(!process.env.APP_TEST_URL && process.env.APP_TEST_BUILD !== 'production', 'Requires the built production service worker')
  test.setTimeout(120000)
  await page.goto('/')
  await expect(page.locator('.offline-status')).toHaveText(/^OFFLINE READY/, { timeout: 60000 })
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByRole('button', { name: 'START NOW', exact: true })).toBeVisible()
  await page.locator('input[type=file]').first().setInputFiles({ name: 'offline.pdf', mimeType: 'application/pdf', buffer: makePdf([{ lines: ['0.000 5.000 30', '5.000 10.000 40'] }]) })
  await expect(page.locator('.ocr-review-row')).toHaveCount(2)
  await page.getByRole('button', { name: 'CANCEL', exact: true }).click()
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 1000; c.height = 500
    const x = c.getContext('2d')!; x.fillStyle = '#fff'; x.fillRect(0, 0, 1000, 500); x.fillStyle = '#000'; x.font = '32px Arial'
    for (const [i, values] of [['FROM', 'TO', 'SPEED'], ['0.000', '5.000', '30'], ['5.000', '10.000', '40'], ['10.000', '15.000', '35']].entries()) {
      for (const [j, text] of values.entries()) x.fillText(text, 40 + j * 330, 70 + i * 100)
    }
    return c.toDataURL().split(',')[1]
  })
  await page.locator('input[type=file]').first().setInputFiles({ name: 'offline.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await expect(page.locator('.ocr-review, .ocr-error').first()).toBeVisible({ timeout: 60000 })
  if (await page.locator('.ocr-error').isVisible()) throw new Error(await page.locator('.ocr-error').innerText())
  await expect(page.locator('.ocr-review-row')).toHaveCount(3)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.getByRole('button', { name: 'CANCEL', exact: true }).click()
  await expect(page.locator('.offline-status')).toHaveText(/^OFFLINE READY/)
  await page.getByRole('button', { name: 'START NOW', exact: true }).click()
  await expect(page.locator('.offline-status')).toHaveCount(0)
  await expect(page.locator('.rally-footer')).toBeHidden()
  await expect(page.getByRole('status').filter({ hasText: 'GPS acquiring' })).toBeVisible()

})

test('stationary lock ignores one speed spike and confirms three moving fixes', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-18T10:00:00+05:30') })
  await page.clock.pauseAt(new Date('2026-12-18T10:00:01+05:30'))
  await page.goto('/')
  await page.getByRole('button', { name: 'START NOW', exact: true }).click()
  const fix = async (m: number, speed: number) => page.evaluate(({ m, speed }) => (window as any).__gps.emit(m, 4, speed), { m, speed })
  await fix(0, 0)
  await page.clock.fastForward(1000); await fix(0, 0)
  await page.clock.fastForward(3000); await fix(0, 0)
  expect((await saved(page, 'tsd:gps:v01')).isStationary).toBe(true)
  await page.clock.fastForward(1000); await fix(10, 2.5)
  expect((await saved(page, 'tsd:gps:v01')).rawDistanceKm).toBe(0)
  await page.clock.fastForward(1000); await fix(0, 0)
  expect((await saved(page, 'tsd:gps:v01')).stationaryReleaseFixes).toBe(0)
  for (const m of [10, 15]) {
    await page.clock.fastForward(1000); await fix(m, 2.5)
    expect((await saved(page, 'tsd:gps:v01')).isStationary).toBe(true)
    expect((await saved(page, 'tsd:gps:v01')).rawDistanceKm).toBe(0)
  }
  await page.clock.fastForward(1000); await fix(20, 2.5)
  expect((await saved(page, 'tsd:gps:v01')).isStationary).toBe(false)
  expect((await saved(page, 'tsd:gps:v01')).rawDistanceKm).toBeCloseTo(0.02, 3)
})

test('PDF preserves DZ and FZ identity and requires unidentified zones to be selected', async ({ page }) => {
  await page.goto('/')
  await page.locator('input[type=file]').first().setInputFiles({ name: 'zones.pdf', mimeType: 'application/pdf', buffer: makePdf([{ lines: ['0.000 5.000 30', '5.000 6.000 DZ 1 MINUTE', '6.000 7.000 FZ 20', '7.000 8.000 1 MINUTE'] }]) })
  await expect(page.locator('.ocr-review-row')).toHaveCount(4)
  await expect(page.getByLabel('Row 2 type', { exact: true })).toHaveValue('DZ:zone_time')
  await expect(page.getByLabel('Row 3 type', { exact: true })).toHaveValue('FZ:zone_speed')
  const confirm = page.getByRole('button', { name: 'CONFIRM & LOAD', exact: true })
  await expect(page.getByRole('checkbox', { name: 'I checked every row against the original' })).toBeDisabled()
  await expect(confirm).toBeDisabled()
  await page.getByLabel('Row 4 type', { exact: true }).selectOption('DZ:zone_time')
  await page.getByRole('checkbox', { name: 'I checked every row against the original' }).check()
  await confirm.click()
  const settings = await saved(page, 'tsd:settings:v03')
  expect(settings.sectors.map((s: any) => s.zoneType ?? null)).toEqual([null, 'DZ', 'FZ', 'DZ'])
  expect(settings.sectors[1].zoneDurationSeconds).toBe(60)
})

test('legacy completed sessions use the recorded end-distance and expose uncertain reconstruction', async ({ page }) => {
  // Seed after pagehide flushes the previous app's in-memory state.
  await page.addInitScript(() => {
    const fixture = sessionStorage.getItem('legacy-fixture')
    if (fixture) {
      const { run, gps } = JSON.parse(fixture)
      localStorage.setItem('tsd:session:v03', JSON.stringify(run))
      if (gps) localStorage.setItem('tsd:gps:v01', JSON.stringify(gps))
      sessionStorage.removeItem('legacy-fixture')
    }
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'START NOW', exact: true }).click()
  await page.getByRole('button', { name: 'END SESSION', exact: true }).click()
  await page.evaluate(() => {
    const run = JSON.parse(localStorage.getItem('tsd:session:v03')!)
    delete run.finalResult; delete run.finalResultSource; delete run.settingsSnapshot
    run.eventLogs.find((e: any) => e.type === 'session-ended').odoKm = 12
    const gps = JSON.parse(localStorage.getItem('tsd:gps:v01')!); gps.rawDistanceKm = 1000
    sessionStorage.setItem('legacy-fixture', JSON.stringify({ run, gps }))
  })
  await page.reload()
  await page.getByRole('button', { name: 'RALLY', exact: true }).click()
  await expect(page.locator('.session-summary')).toContainText('12.000')
  await expect(page.locator('.session-summary')).toContainText('inferred settings')
  expect((await saved(page)).finalResultSource).toBe('end-event')
  await page.evaluate(() => {
    const run = JSON.parse(localStorage.getItem('tsd:session:v03')!)
    delete run.finalResult; delete run.finalResultSource; run.eventLogs = []
    sessionStorage.setItem('legacy-fixture', JSON.stringify({ run }))
  })
  await page.reload()
  await page.getByRole('button', { name: 'RALLY', exact: true }).click()
  await expect(page.locator('.session-summary')).toContainText('Estimated legacy result')
  expect((await saved(page)).finalResultSource).toBe('legacy-estimate')
})
