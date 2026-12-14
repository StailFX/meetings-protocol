// Starts a fresh browser session against the running editor, API and board.
const { chromium } = require('playwright-core')
const assert = require('node:assert/strict')

async function mockEditor(page) {
  const fixture = require('../fixtures/protocol_edge_cases.json')
  const sample = fixture.cases.find(item => item.id === 'self-commitment')
  const segment = sample.segments[0]
  const assignee = 'Александра Константиновна Рождественская-Белозерская'
  const url = process.env.F2_EDITOR_URL || 'http://127.0.0.1:5174/'
  assert.equal(new URL(url).hostname, '127.0.0.1')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.route('**/src/dev.tsx*', route => route.fulfill({
    contentType: 'application/javascript',
    body: `import { mount } from '/src/entry.tsx'
      mount(document.getElementById('app'), {
        embedded: true, auth: { role: 'lead' },
        navigate: path => document.body.dataset.path = path
      })`,
  }))
  await page.route('**/api/**', route => {
    const req = route.request()
    if (!req.url().endsWith('/runs') || req.method() !== 'POST') return route.abort()
    return route.fulfill({ json: {
      ...req.postDataJSON(), runId: 'draft', revision: 1, segments: sample.segments,
      participants: [segment.speaker, assignee],
      actions: [{ ...sample.expected.actions[0], assignee, id: 'a1', segmentId: segment.id, quote: segment.text }],
      decisions: [], openQuestions: [],
    } })
  })
  await page.goto(url)
  const text = page.getByLabel('Расшифровка', { exact: true })
  await text.waitFor()
  const hero = await page.locator('.protocol-intro').boundingBox()
  const form = await page.locator('form').boundingBox()
  assert.ok(form.y >= hero.y + hero.height + 16, 'Embedded editor needs space below the header')
  assert.equal(await text.evaluate(el => getComputedStyle(el).resize), 'none')
  await page.getByRole('button', { name: 'Загрузить аудио' }).press('Enter')
  assert.equal(await page.locator('body').getAttribute('data-path'), '/meetings?source=audio')
  async function checkCalendar(label) {
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 800 })
      assert.equal(await page.locator('input[type=date],select').count(), 0)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label + width)
      if (label === 'Срок') {
        const name = page.getByRole('combobox', { name: /Исполнитель/ }).getByText(assignee, { exact: true })
        assert.ok(await name.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
          'Assignee name should wrap without clipping at ' + width)
      }
      const trigger = page.getByLabel(label, { exact: true })
      await trigger.press('Enter')
      const dialog = page.getByRole('dialog')
      const box = await dialog.boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= width, JSON.stringify({ width, box }))
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
    }
  }
  await checkCalendar('Дата встречи')
  await text.fill(segment.speaker + ': ' + segment.text)
  await page.getByLabel('Участники').fill(segment.speaker)
  await page.getByLabel('Участники').press('Enter')
  await page.getByRole('button', { name: 'Создать черновик' }).click()
  await page.getByRole('article').waitFor()
  await checkCalendar('Срок')
  console.log('Mock editor and draft passed at 320–1440px')
}

async function test() {
  const live = process.env.F2_LIVE === '1'
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const context = await browser.newContext()
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    await page.clock.setFixedTime(new Date('2026-12-11T12:00:00Z'))
    if (process.env.F2_MOCK === '1') return await mockEditor(page)
    await page.goto(process.env.F2_EDITOR_URL || 'http://127.0.0.1:5174/')
    await page.getByLabel('Расшифровка').fill(
      'Анна: Я пришлю смету по выставке 15 декабря 2026 года.\nНужно подготовить макет приглашения. Исполнителя и срок определим позже.'
    )
    await page.getByLabel('Участники').fill('Анна, Олег')
    await page.getByLabel('Участники').press('Enter')
    await page.getByLabel('Дата встречи').click()
    await page.locator('[data-date="2026-12-11"]').click()
    await page.getByLabel('Часовой пояс').fill('Europe/Moscow')
    await page.getByRole('option', {name: /Europe\/Moscow/}).click()
    await page.getByLabel('Способ разбора').click()
    await page.getByRole('option', {name: live ? 'GigaChat' : 'Без модели'}).click()
    const created = page.waitForResponse(r => r.url().endsWith('/api/runs') && r.request().method()==='POST', { timeout: 100000 })
    await page.getByRole('button', { name:'Создать черновик' }).click()
    const response = await created
    assert.equal(response.status(),200, await response.text())
    const run = await response.json()
    assert.equal(run.actions.length,2)
    if (live) {
      const first=run.actions.find(a=>a.segmentId==='s1')
      assert.equal(first.assignee,'Анна')
      assert.equal(first.dueDate,'2026-12-15')
    }
    const candidate=run.actions.find(a=>a.segmentId==='s2')
    assert.equal(candidate.assignee,null)
    assert.equal(candidate.dueDate,null)
    await page.waitForURL(u=>u.searchParams.get('runId')===run.runId)
    await page.reload()
    const card=page.getByRole('article',{name:candidate.title,exact:true})
    await card.getByLabel('Исполнитель',{exact:true}).click()
    await card.getByRole('option', {name: 'Олег'}).click()
    await card.getByRole('button',{name:'Сохранить правки'}).click()
    await page.getByText('Правки сохранены.').waitFor()
    await page.reload()
    assert.equal(await card.getByLabel('Исполнитель',{exact:true}).textContent(),'Олег')
    await card.getByLabel('Срок').click()
    await card.locator('[data-date="2026-12-18"]').click()
    await card.getByRole('button',{name:'Сохранить правки'}).click()
    await page.getByText('Правки сохранены.').waitFor()
    await card.getByRole('checkbox').click()
    const published=page.waitForResponse(r=>r.url().endsWith('/publish'))
    await page.getByRole('button',{name:'Опубликовать выбранные'}).click()
    const receipt=await published
    assert.equal(receipt.status(),200,await receipt.text())
    const data=await receipt.json()
    assert.equal(data.taskIds.length,1)
    assert.equal(data.run.actions.filter(a=>!a.taskId).length,1)
    const secondTab=await context.newPage()
    await secondTab.goto(page.url())
    const replay=await secondTab.request.post(receipt.url(),{ data:receipt.request().postDataJSON() })
    assert.deepEqual(await replay.json(),data)
    await page.getByRole('link',{name:'Открыть доску'}).click()
    const boardCard=page.getByRole('article')
    await boardCard.waitFor()
    assert.equal(await boardCard.count(),1)
    assert.equal(await boardCard.getByRole('heading').textContent(),candidate.title)
    assert.equal(await boardCard.locator('blockquote').textContent(),candidate.quote)
    await page.reload()
    await page.getByRole('link',{name:'Открыть реплику'}).click()
    await page.waitForURL(u=>u.searchParams.get('runId')===run.runId && u.searchParams.get('segmentId')===candidate.segmentId)
    await card.locator('blockquote').waitFor({state:'visible'})
    console.log(JSON.stringify({mode:run.mode,runId:run.runId,taskId:data.taskIds[0],source:candidate.segmentId,boardCards:1,remainingDrafts:1}))
  } finally { await browser.close() }
}
test().catch(error=>{ console.error(error);process.exitCode=1 })
