const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const {chromium, _electron} = require(path.join(process.cwd(),'node_modules/playwright-core'))
const [label, root, mode, cdp] = process.argv.slice(2)
const shots = process.env.FIXTURE_SHOTS
const hosted = process.platform === 'darwin'
const report = (name, result) => console.log('ACCOUNT_RECEIPT '+JSON.stringify({label,name,result}))
const join = (...parts) => path.join(root,...parts)
let page, electron, browser
let incomplete = false
const delay = (ms) => new Promise(resolve=>setTimeout(resolve,ms))
async function check(name, work) {
  try { report(name, await work()) }
  catch (error) { incomplete = true; report(name, {blocked:hosted ? error.name : error.message.split('\n')[0],stage:stages.get(name) ?? null}) }
}
async function shot(name) {
  if (!shots) return
  let timer
  const capture = async () => {
    const session = await page.context().newCDPSession(page)
    try {
      const {data} = await session.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
      return data
    } finally { void session.detach().catch(()=>{}) }
  }
  try {
    const data = await Promise.race([capture(),new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Capture timed out')),4000)
    })])
    fs.writeFileSync(path.join(shots,label+'-'+name+'.png'),Buffer.from(data,'base64'))
  } catch (error) { report('screenshot '+name,{blocked:error.name}) }
  finally { clearTimeout(timer) }
}
async function list() {
  return page.evaluate(async () => {
    const results = {}
    for (const p of ['codex','claude']) {
      const a = await window.api[p+'Accounts'].list()
      results[p] = {active:a.activeAccountId, accounts:a.accounts.map(x=>x.email)}
    }
    return results
  })
}
const stages = new Map()
const stage = (name, detail) => stages.set(name, detail)
async function openMenu(provider) {
  for (let i=0; i<2; i++) if (await page.getByRole('menu').count()) await page.keyboard.press('Escape')
  let trigger = page.getByRole('button',{name:new RegExp('Open '+provider+' details and account switcher','i')})
  if (!(await trigger.count())) {
    await page.getByRole('button',{name:'Usage',exact:true}).first().press('Enter')
    trigger = page.getByRole('menu').first().getByRole('menuitem').filter({hasText:new RegExp(provider,'i')}).first()
    await trigger.focus()
    await trigger.press('ArrowRight')
    await page.getByRole('menu').nth(1).waitFor()
  } else {
    await trigger.first().click()
  }
  const menu = page.getByRole('menu').last()
  await menu.waitFor()
  await menu.locator('[data-variant="account-row"]').first().waitFor()
  return menu
}
async function selectMenu(provider, who) {
  const menu = await openMenu(provider)
  const row = menu.locator('[data-variant="account-row"]').filter({hasText:who}).first()
  await row.press('Enter')
}
function installClaudeFixture({session}) {
  const fixture = session.defaultSession
  fixture.protocol.handle('https', (request) => {
    if (request.url !== 'https://api.anthropic.com/api/oauth/usage') {
      return new Response(null,{status:503})
    }
    const token = request.headers.get('authorization')
    const utilization = token === 'Bearer fixture-a' ? 17 : token === 'Bearer fixture-b' ? 39 : null
    if (utilization === null) return new Response(null,{status:401})
    return Response.json({five_hour:{utilization,resets_at:new Date(Date.now()+3600000).toISOString()}})
  })
  return true
}
async function installLinuxClaudeFixture(port) {
  const targets = await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()
  const socket = new WebSocket(targets[0].webSocketDebuggerUrl)
  try {
    const result = await new Promise((resolve,reject)=>{
      const expire=setTimeout(()=>reject(Error('Fixture setup timed out')),5000)
      socket.addEventListener('open',()=>socket.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{
        expression:'('+installClaudeFixture.toString()+')(process.mainModule.require("electron"))',
        returnByValue:true
      }})),{once:true})
      socket.addEventListener('message',message=>{
        const value=JSON.parse(message.data)
        if (value.id!==1) return
        clearTimeout(expire)
        resolve(value.result?.result?.value)
      })
    })
    assert.equal(result,true)
  } finally { socket.close() }
}
async function main() {
  if (hosted) {
    assert(process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted')
    electron = await _electron.launch({args:[process.cwd(),'--password-store=basic','--disable-renderer-backgrounding','--disable-background-timer-throttling'],env:{
      HOME:process.env.HOME,USER:process.env.USER,LOGNAME:process.env.LOGNAME,SHELL:'/bin/bash',
      PATH:[join('bin'),path.dirname(process.execPath),'/usr/bin','/bin','/usr/sbin','/sbin'].join(':'),
      ...(process.env.SECURITYSESSIONID ? {SECURITYSESSIONID:process.env.SECURITYSESSIONID} : {}),
      TMPDIR:join('tmp'),CLAUDE_CONFIG_DIR:join('claude'),CODEX_HOME:join('codex'),
      ORCA_E2E_HOME_DIR:process.env.HOME,ORCA_E2E_USER_DATA_DIR:join('data'),
      ORCA_DISABLE_MACOS_LOGIN_SHELL:'1',ORCA_BACKGROUND_LAUNCH:'1',ORCA_TELEMETRY_DISABLED:'1',
      ORCA_E2E_HEADLESS:'1',NODE_ENV:'development'
    },timeout:45000})
    page = await electron.firstWindow({timeout:30000})
    assert(await electron.evaluate(({app},data)=>app.getPath('userData')===data,join('data')))
    if (mode!=='claude-usage') await electron.evaluate(installClaudeFixture)
  } else {
    browser = await chromium.connectOverCDP('http://127.0.0.1:'+cdp,{timeout:15000})
    page = browser.contexts()[0].pages()[0]
  }
  page.setDefaultTimeout(6500)
  await page.setViewportSize({width:1440,height:900})
  await page.waitForFunction(()=>window.__store && window.api?.codexAccounts,{},{timeout:25000})
  const later = page.getByText('Set up later',{exact:true}).first()
  if (await later.isVisible()) await later.click()
  const onboarding = page.getByRole('button',{name:/skip for now|continue without|finish setup/i}).first()
  if (await onboarding.isVisible()) await onboarding.click()
  for (const label of ['Got it','Stay in terminal','Not now','Dismiss notice']) {
    const button = page.getByRole('button',{name:label,exact:true}).first()
    if (await button.isVisible()) await button.click({timeout:1800}).catch(()=>{})
  }
  if (mode === 'claude-usage') {
    await check('Claude usage routing',async()=>{
      if (hosted) assert(await electron.evaluate(installClaudeFixture))
      else await installLinuxClaudeFixture(process.argv[6])
      const readings=[]
      for (const letter of ['a','b']) {
        readings.push(await page.evaluate(async letter=>{
          await window.api.claudeAccounts.select({accountId:'claude-'+letter})
          const {claude}=await window.api.rateLimits.refreshClaudeForTarget({runtime:'host',wslDistro:null})
          return {used:claude?.session?.usedPercent,status:claude?.status}
        },letter))
      }
      report('Claude usage readings',readings)
      assert.deepEqual(readings.map(r=>r.used),[17,39])
      return readings
    })
    return
  }
  if (mode === 'diagnose') {
    console.log((await page.locator('body').innerText()).slice(0,3000))
    console.log(await page.getByRole('button').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('aria-label') || n.getAttribute('title') || n.textContent).filter(Boolean).slice(-60)))
    await check('diagnose menu', async()=>{
      const menu = await openMenu('Codex')
      console.log((await menu.innerText()).slice(0,1600))
      console.log(await page.getByRole('menu').count())
      await shot('diagnose')
      return 'captured'
    })
    return
  }
  if (mode === 'reset' || mode === 'timeout') {
    await check(mode, async () => {
      fs.writeFileSync(join('bin','provider-control.json'),JSON.stringify({timeoutFirstSpend:mode==='timeout'}))
      const snapshot = (refresh) => page.evaluate(async refresh => {
        const r = window.api.rateLimits
        const {codex} = refresh ? await r.refreshCodexForTarget({runtime:'host',wslDistro:null}) : await r.get()
        return {used:codex?.session?.usedPercent, credits:codex?.rateLimitResetCredits?.availableCount, status:codex?.status}
      },refresh)
      const before = await snapshot(true)
      assert.equal(before.used,100,JSON.stringify(before))
      assert.equal(before.credits,1,JSON.stringify(before))
      const consume = () => page.evaluate(async () => {
        try { return (await window.api.rateLimits.consumeCodexResetCredit()).outcome }
        catch { return 'rejected' }
      })
      const first = await consume()
      let retry = null
      if (mode==='timeout') {
        assert.equal(first,'rejected')
        retry = await consume()
      }
      const after = await snapshot(true)
      const events = fs.readFileSync(join('bin','provider-events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(e=>e.event==='consume')
      const proof = {before, first, retry, after, attempts:events.length, spends:events.filter(e=>e.freshSpend).length, sameKey:new Set(events.map(e=>e.key)).size===1}
      report(mode+' observations',proof)
      assert.equal(proof.spends,1)
      assert.equal(proof.attempts,mode==='timeout'?2:1)
      assert(proof.sameKey)
      assert.equal(after.used,0)
      assert.equal(after.credits,0)
      return proof
    })
    return
  }
  await check('saved accounts', async () => {
    const observed = await list()
    assert.equal(observed.codex.accounts.length,2)
    assert.equal(observed.claude.accounts.length,2)
    return observed
  })
  if (mode === 'reopen') return
  if (mode !== 'save') {
    await page.evaluate(async()=>{
      const state = window.__store.getState()
      const target = {runtime:'host',wslDistro:null}
      await Promise.allSettled([state.refreshCodexRateLimitsForTarget(target),state.refreshClaudeRateLimitsForTarget(target)])
    })
  }
  if (mode === 'full' || mode === 'menus' || mode === 'menu-default') for (const provider of ['Codex','Claude']) {
    await check(provider+' menu',async()=>{
      const menu = await openMenu(provider)
      await menu.getByText(provider.toLowerCase()+'-b@example.invalid',{exact:false}).first().waitFor()
      await shot(provider+'-menu')
      const rows = await menu.locator('[data-variant="account-row"]').evaluateAll(nodes=>nodes.map(node=>({
        label:(node.getAttribute('title') ?? '')+' '+node.textContent,
        checked:node.getAttribute('aria-current')==='true'
      })))
      if (!hosted) report(provider+' rendered account rows',rows)
      assert(rows.some(row=>row.label.includes(provider.toLowerCase()+'-a@example.invalid') && row.checked===(mode!=='menu-default')))
      assert(rows.some(row=>row.label.includes(provider.toLowerCase()+'-b@example.invalid') && !row.checked))
      assert(rows.some(row=>row.label.includes('System default') && row.checked===(mode==='menu-default')))
      await page.keyboard.press('Escape')
      return rows.map(r=>({label:r.label.match(/(?:codex|claude)-[ab]@example\.invalid|System default|Manage accounts|Usage unavailable|Signed out|Accounts|Used|Left/i)?.[0] ?? 'other',checked:r.checked}))
    })
  }
  if (mode === 'restart' || mode === 'restart-default') await check('Restart Codex terminal',async()=>{
    stage('Restart Codex terminal','launch app terminal')
    const worktree = await page.evaluate(async folder=>{
      const call = (method, params) => window.api.runtime.call({method,params})
      await call('repo.add',{path:folder,kind:'folder',displayName:'Fixture Folder'})
      const listed = await call('worktree.list',{})
      const worktree = listed.result?.worktrees[0]?.id
      if (!worktree) return null
      const launch = await call('agent.launch',{agent:'codex',surface:'terminal',presentation:'focused',target:{kind:'existing',worktree}})
      return launch.ok ? worktree : null
    },join('project'))
    assert(worktree)
    const launchHomes = () => fs.existsSync(join('bin','terminal-homes')) ? fs.readFileSync(join('bin','terminal-homes'),'utf8').trimEnd().split('\n') : []
    async function waitForHome(after, expected) {
      for (let attempt=0; attempt<45; attempt++) {
        const homes=launchHomes().slice(after)
        if (homes.some(home=>expected.some(suffix=>home.endsWith(suffix)))) return
        await delay(150)
      }
      throw Error('Stand-in did not start with the selected account home')
    }
    stage('Restart Codex terminal','verify the stand-in starts on A')
    await waitForHome(0,['/codex-a/home'])
    await delay(850)
    const notice = page.getByRole('button',{name:'Restart',exact:true})
    for (const name of mode==='restart-default' ? ['System default'] : ['codex-b@example.invalid','System default']) {
      stage('Restart Codex terminal',name.startsWith('codex')?'pick B in menu':'pick System default in menu')
      try { await selectMenu('Codex',name) } catch (error) { throw Error('Could not select '+name+' in the Codex menu ('+error.message.split('\n')[0]+')') }
      for (let attempt=0; attempt<30; attempt++) {
        if ((await list()).codex.active === (name.startsWith('codex')?'codex-b':null)) break
        await delay(120)
      }
      assert.equal((await list()).codex.active,name.startsWith('codex')?'codex-b':null,'Menu did not select the target')
      for (let i=0; i<2; i++) if (await page.getByRole('menu').count()) await page.keyboard.press('Escape')
      stage('Restart Codex terminal','wait for the notice after changing the account')
      await notice.waitFor({timeout:12000}).catch(()=>{throw Error('Restart notice did not render after selecting '+name)})
      await shot(name.startsWith('codex')?'restart-b':'restart-system')
      stage('Restart Codex terminal','click Restart and verify the stand-in home')
      const offset = launchHomes().length
      await notice.click()
      await waitForHome(offset,name.startsWith('codex')?['/codex-b/home']:['/codex','/.codex','/codex-runtime-home/home'])
      await notice.waitFor({state:'hidden'})
      assert.equal((await list()).codex.active,name.startsWith('codex')?'codex-b':null)
      report('Restart target observed',name.startsWith('codex')?'B':'System default')
    }
    return mode==='restart-default' ? 'Restart notice and new System default launch observed' : 'Restart notices and new launches observed'
  })
  if (mode === 'restart' || mode === 'restart-default' || mode==='menu-default') return
  async function openSettings() {
    for (let i=0; i<2; i++) if (await page.getByRole('menu').count()) await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await page.evaluate(()=>{
      const s = window.__store.getState()
      s.openSettingsTarget({pane:'accounts',repoId:null})
      s.openSettingsPage()
    })
  }
  async function providerSettings(p) {
    const section=page.locator('#accounts-'+p)
    const collapsed=section.locator('button[aria-controls="accounts-'+p+'-details"][aria-expanded="false"]')
    if (await collapsed.isVisible()) await collapsed.click()
    return section
  }
  if (mode === 'full' || mode === 'menus' || mode === 'rendered-default') await check('Settings',async()=>{
    await openSettings()
    const settings = {}
    for (const p of ['codex','claude']) {
      const section=await providerSettings(p)
      await section.getByText(p+'-b@example.invalid',{exact:false}).first().waitFor()
      settings[p] = await section.locator('[data-account-card]').evaluateAll(nodes=>nodes.map(n=>({
        label:n.getAttribute('data-saved-account') || (n.textContent.includes('System default') ? 'System default' : 'other'),
        current:n.hasAttribute('data-current')
      })))
      await shot(p+'-settings'+(mode==='rendered-default'?'-system':''))
    }
    if (mode==='rendered-default') {
      assert(settings.codex.some(x=>x.label==='System default' && x.current))
      assert(settings.claude.some(x=>x.label==='System default' && x.current))
    }
    return settings
  })
  if (mode==='rendered-default') return
  if (mode==='menus') {
    await check('Settings System default',async()=>{
      await page.evaluate(async()=>{
        for (const p of ['codex','claude']) await window.api[p+'Accounts'].select({accountId:null})
        await window.__store.getState().fetchSettings()
      })
      const observed={}
      for (const p of ['codex','claude']) {
        const section=await providerSettings(p)
        const row=section.locator('[data-account-card][data-current]').filter({hasText:'System default'})
        await row.waitFor()
        observed[p]=true
        await shot(p+'-settings-system')
      }
      return observed
    })
    return
  }
  if (mode === 'full') await check('Codex usage routing',async()=>{
    const events = () => fs.readFileSync(join('bin','provider-events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
    for (const id of ['codex-a','codex-b']) {
      const offset=events().length
      const observed=await page.evaluate(async id=>{
        await window.api.codexAccounts.select({accountId:id})
        const r=await window.api.rateLimits.refreshCodexForTarget({runtime:'host',wslDistro:null})
        return r.codex?.session?.usedPercent
      },id)
      assert.equal(observed,100)
      assert(events().slice(offset).some(e=>e.event==='account/rateLimits/read' && e.environment.CODEX_HOME?.endsWith('/'+id+'/home')))
    }
    return 'Fresh app-server readings used the selected A and B homes'
  })
  await check('Save profile',async()=>{
    await page.evaluate(async()=>{
      await window.api.codexAccounts.select({accountId:'codex-b'})
      await window.api.claudeAccounts.select({accountId:'claude-b'})
    })
    const selected = await list()
    assert.equal(selected.codex.active,'codex-b')
    assert.equal(selected.claude.active,'claude-b')
    return selected
  })
  if (mode==='save') return
  if (mode === 'full') await check('System default',async()=>{
    for (const p of ['Codex','Claude']) {
      await selectMenu(p,'System default')
      const selected = await list()
      assert.equal(selected[p.toLowerCase()].active,null)
      await openMenu(p)
      await shot(p+'-system')
      await page.keyboard.press('Escape')
    }
    await page.evaluate(async()=>{
      await window.api.codexAccounts.select({accountId:'codex-b'})
      await window.api.claudeAccounts.select({accountId:'claude-b'})
    })
    return 'Both selected'
  })
  await check('Remove',async()=>{
    await openSettings()
    for (const p of ['codex','claude']) {
      const section=await providerSettings(p)
      const row=section.locator('[data-saved-account="'+p+'-a"]')
      stage('Remove','open '+p+' row actions')
      await row.getByRole('button',{name:/More actions for/i}).press('Enter').catch(()=>{throw Error(p+' row actions inaccessible')})
      stage('Remove','choose '+p+' remove action')
      await page.getByRole('menuitem',{name:/^Remove/}).press('Enter').catch(()=>{throw Error(p+' remove menu action inaccessible')})
      stage('Remove','confirm '+p+' removal')
      await page.getByRole('button',{name:'Remove account',exact:true}).press('Enter').catch(()=>{throw Error(p+' remove confirmation inaccessible')})
      await row.waitFor({state:'detached'})
    }
    const observed=await list()
    assert.deepEqual(observed.codex.accounts,['codex-b@example.invalid'])
    assert.deepEqual(observed.claude.accounts,['claude-b@example.invalid'])
    return observed
  })
  if (mode==='remove' && incomplete) await check('Remove through desktop IPC',async()=>{
    await page.evaluate(async()=>{
      for (const p of ['codex','claude']) {
        const api=window.api[p+'Accounts']
        if ((await api.list()).accounts.some(a=>a.id===p+'-a')) await api.remove({accountId:p+'-a'})
      }
    })
    const observed=await list()
    assert.deepEqual(observed.codex.accounts,['codex-b@example.invalid'])
    assert.deepEqual(observed.claude.accounts,['claude-b@example.invalid'])
    assert.equal(observed.codex.active,'codex-b')
    assert.equal(observed.claude.active,'claude-b')
    return observed
  })
}
main().catch(error=>{
  report('driver',{blocked:hosted ? error.name : error.message.split('\n')[0]})
  process.exitCode=1
}).finally(async()=>{
  if (electron) await Promise.race([electron.close().catch(()=>{}),delay(7500)])
  if (browser) await browser.close()
  process.exit(process.exitCode || Number(incomplete))
})
