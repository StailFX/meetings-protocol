// Starts a fresh browser session against the running editor, API and board.
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import fixture from '../fixtures/protocol_edge_cases.json' with { type: 'json' }
import type { Page, Locator } from 'playwright-core'

async function mockEditor(page: Page) {
  const sample = fixture.cases.find(item => item.id === 'self-commitment')!
  const second = fixture.cases.find(item => item.id === 'deadline-belongs-to-deliverable')!
  const segment = sample.segments[0]
  const secondSegment = { ...second.segments[0], id: 's2' }
  const assignee = 'Александра Константиновна Рождественская-Белозерская'
  const url = process.env.F2_EDITOR_URL || 'http://127.0.0.1:5174/'
  assert.equal(new URL(url).hostname, '127.0.0.1')
  const pageErrors: Error[] = []
  page.on('pageerror', err => pageErrors.push(err))
  let runState: any = null
  let streamRequestId = null
  let runRequestId = null
  let savedPayload: any = null
  let publishedPayload: any = null
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.route('**/src/dev.tsx*', route => route.fulfill({
    contentType: 'application/javascript',
    body: `import { mount } from '/src/entry.tsx'
      mount(document.getElementById('app'), {
        embedded: true, auth: { role: 'lead' },
        navigate: path => document.body.dataset.path = path
      })`,
  }))
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const req = route.request()
    const pathname = new URL(req.url()).pathname
    if (req.method() !== 'POST') return route.abort()
    const body = req.postDataJSON()
    if (pathname.endsWith('/runs/stream')) {
      streamRequestId = body.requestId
      return route.fulfill({ status: 404, json: { error: 'not_found' } })
    }
    if (pathname.endsWith('/runs')) {
      runRequestId = body.requestId
      runState = {
        ...body, runId: 'draft', meetingId: 'm1', sourceRevisionId: 'sr1', revision: 1,
        segments: [segment, secondSegment],
        participants: [segment.speaker, assignee, second!.expected.actions[0].assignee],
        actions: [
          { ...sample!.expected.actions[0], assignee, id: 'a1', segmentId: segment.id, quote: segment.text, taskId: null },
          { ...second!.expected.actions[0], id: 'a2', segmentId: secondSegment.id, quote: secondSegment.text, taskId: null },
        ],
        decisions: [], openQuestions: [],
      }
      return route.fulfill({ json: runState })
    }
    if (pathname.endsWith('/runs/draft/answer') && runState) {
      assert.equal(body.expectedRevision, runState.revision)
      savedPayload = body
      runState = {
        ...runState,
        revision: runState.revision + 1,
        actions: runState.actions.map((action: any) => action.id === body.actionId
          ? { ...action, title: body.title, assignee: body.assignee, dueDate: body.dueDate }
          : action),
      }
      return route.fulfill({ json: runState })
    }
    if (pathname.endsWith('/runs/draft/publish') && runState) {
      assert.equal(body.expectedRevision, runState.revision)
      publishedPayload = body
      const publishedIds = new Set(body.proposalIds)
      runState = {
        ...runState,
        revision: runState.revision + 1,
        actions: runState.actions.map((action: any) => publishedIds.has(action.id)
          ? { ...action, taskId: 'task-' + action.id }
          : action),
      }
      return route.fulfill({ json: { run: runState, taskIds: body.proposalIds.map((id: string) => 'task-' + id) } })
    }
    return route.abort()
  })
  await page.goto(url)
  const text = page.getByLabel('Расшифровка', { exact: true })
  await text.waitFor()
  const hero = await page.locator('.protocol-intro').boundingBox()
  const form = await page.locator('form').boundingBox()
  assert.ok(form!.y >= hero!.y + hero!.height + 16, 'Embedded editor needs space below the header')
  assert.equal(await text.evaluate(el => getComputedStyle(el).resize), 'none')
  await page.getByRole('button', { name: 'Загрузить аудио' }).press('Enter')
  assert.equal(await page.locator('body').getAttribute('data-path'), '/meetings?source=audio')
  async function checkCalendar(label: string, scope: Page | Locator = page) {
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 800 })
      assert.equal(await page.locator('input[type=date],select').count(), 0)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label + width)
      if (label === 'Срок') {
        const name = scope.getByRole('combobox', { name: /Исполнитель/ }).getByText(assignee, { exact: true })
        assert.ok(await name.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
          'Assignee name should wrap without clipping at ' + width)
      }
      const trigger = scope.getByLabel(label, { exact: true })
      await trigger.press('Enter')
      const dialog = page.getByRole('dialog')
      const box = await dialog.boundingBox()
      assert.ok(box!.x >= 0 && box!.x + box!.width <= width, JSON.stringify({ width, box }))
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
    }
  }
  await checkCalendar('Дата встречи')
  await text.fill(segment.speaker + ': ' + segment.text)
  await page.getByLabel('Участники').fill(segment.speaker!)
  await page.getByLabel('Участники').press('Enter')
  await page.getByRole('button', { name: 'Создать черновик' }).click()
  const firstCard = page.getByRole('article', { name: sample!.expected.actions[0].title, exact: true })
  const secondCard = page.getByRole('article', { name: second!.expected.actions[0].title, exact: true })
  await firstCard.waitFor()
  await secondCard.waitFor()
  assert.equal(await page.getByRole('article').count(), 2)
  assert.ok(streamRequestId, 'Expected /runs/stream probe before fallback')
  assert.equal(runRequestId, streamRequestId)
  await checkCalendar('Срок', firstCard)

  // Edit a sibling draft (leave unsaved), then save and publish the first row.
  const unsavedTitle = 'Уточнить у Анны готовность макета к релизу'
  const editedTitle = 'Отправить обновлённую смету'
  await secondCard.getByLabel('Формулировка', { exact: true }).fill(unsavedTitle)
  assert.equal(await secondCard.getByRole('status').textContent(), 'Есть несохранённые правки')
  await firstCard.getByLabel('Формулировка', { exact: true }).fill(editedTitle)
  await firstCard.getByRole('button', { name: 'Сохранить правки' }).click()
  await page.getByText('Правки сохранены.').waitFor()
  assert.ok(savedPayload); assert.equal(savedPayload.actionId, 'a1')
  assert.equal(savedPayload.expectedRevision, 1)
  assert.equal(savedPayload.title, editedTitle)
  assert.equal(savedPayload.assignee, assignee)
  const savedFirstCard = page.getByRole('article', { name: editedTitle, exact: true })
  await savedFirstCard.waitFor()
  assert.equal(await savedFirstCard.getByRole('status').textContent(), 'Готово к публикации')
  assert.equal(await secondCard.getByLabel('Формулировка', { exact: true }).inputValue(), unsavedTitle)
  assert.equal(await secondCard.getByRole('status').textContent(), 'Есть несохранённые правки')

  await savedFirstCard.getByRole('checkbox', { name: 'Выбрать к публикации' }).click()
  await page.getByRole('button', { name: 'Опубликовать выбранные' }).click()
  await page.getByText('Выбранные поручения опубликованы.').waitFor()
  assert.ok(publishedPayload); assert.equal(publishedPayload.expectedRevision, 2)
  assert.deepEqual(publishedPayload.proposalIds, ['a1'])
  assert.equal(await savedFirstCard.getAttribute('data-published'), 'true')
  assert.equal(await savedFirstCard.getByRole('status').textContent(), 'Опубликовано')
  assert.equal(await savedFirstCard.getByLabel('Формулировка', { exact: true }).isDisabled(), true)
  assert.equal(await secondCard.getAttribute('data-published'), null)
  assert.equal(await secondCard.getByLabel('Формулировка', { exact: true }).inputValue(), unsavedTitle)
  assert.equal(await secondCard.getByRole('status').textContent(), 'Есть несохранённые правки')
  assert.equal(await secondCard.getByRole('button', { name: 'Сохранить правки' }).isEnabled(), true)
  assert.ok(runState); assert.equal(runState!.actions.find((action: { id: string; taskId: string | null }) => action.id === 'a2')?.taskId, null)
  assert.deepEqual(pageErrors, [])
  console.log('Mock editor, draft save, publish and sibling preservation passed at 320–1440px')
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
      const first=run.actions.find((a: any)=>a.segmentId==='s1')
      assert.equal(first.assignee,'Анна')
      assert.equal(first.dueDate,'2026-12-15')
    }
    const candidate=run.actions.find((a: any)=>a.segmentId==='s2')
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
    assert.equal(data.run.actions.filter((a: any)=>!a.taskId).length,1)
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
