// DSH host half: completion notifications for conversation / task events.
// Provides a JSON poll endpoint under /dsh-notification-center/ that the
// browser client fetches. Install as a host composition plugin (cordis.yml).
import { spawn } from 'node:child_process'
import { appendFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Fallback notification for when the page cannot deliver one.
// A browser notification is created by page code, which never runs while the
// tab is frozen, discarded, or closed — so the host shows a small always-on-top
// window instead. Windows toasts are intentionally not used: a non-packaged
// desktop process cannot get a toast displayed on Windows 11 (the toast never
// reaches the shell notification database, with or without a registered AUMID),
// while a plain top-level window has no such restriction.
const NATIVE_COOLDOWN_MS = 1500
// While the page polls normally it shows the browser notification itself, so the
// host window stays silent; only a page that has not polled for this long (frozen,
// discarded, closed) gets the host window. Only used in `auto` mode.
const NATIVE_SKIP_IF_CLIENT_POLLED_MS = 6000
// Popup policy: `always` (default) shows the host window for every notification,
// even while the page is open — a plain top-level window is far more reliable than
// a web notification, and the page then only tops up its sound instead of showing
// a second browser notification. `auto` restores the old behaviour where the window
// is reserved for pages that are no longer polling. Set DSH_NOTIFY_POPUP_MODE=auto
// to switch modes without rebuilding.
const NATIVE_POPUP_MODE = process.env.DSH_NOTIFY_POPUP_MODE === 'auto' ? 'auto' : 'always'

const POPUP_SCRIPT = `param([string]$Title = "DeepSeek Harness", [string]$Body = "", [int]$Seconds = 10)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form = New-Object System.Windows.Forms.Form
$form.FormBorderStyle = "None"
$form.StartPosition = "Manual"
$form.TopMost = $true
$form.ShowInTaskbar = $false
$form.Text = $Title
$form.BackColor = [System.Drawing.Color]::FromArgb(30, 32, 38)
$form.Size = New-Object System.Drawing.Size(380, 100)
$area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$form.Location = New-Object System.Drawing.Point(($area.Right - 400), ($area.Bottom - 130))
$lblTitle = New-Object System.Windows.Forms.Label
$lblTitle.Text = $Title
$lblTitle.ForeColor = [System.Drawing.Color]::FromArgb(240, 244, 250)
$lblTitle.Font = New-Object System.Drawing.Font("Microsoft YaHei UI", 11, [System.Drawing.FontStyle]::Bold)
$lblTitle.AutoSize = $false
$lblTitle.Size = New-Object System.Drawing.Size(360, 28)
$lblTitle.Location = New-Object System.Drawing.Point(12, 10)
$lblBody = New-Object System.Windows.Forms.Label
$lblBody.Text = $Body
$lblBody.ForeColor = [System.Drawing.Color]::FromArgb(190, 200, 215)
$lblBody.Font = New-Object System.Drawing.Font("Microsoft YaHei UI", 9)
$lblBody.AutoSize = $false
$lblBody.Size = New-Object System.Drawing.Size(356, 50)
$lblBody.Location = New-Object System.Drawing.Point(12, 38)
$form.Controls.Add($lblTitle)
$form.Controls.Add($lblBody)
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = $Seconds * 1000
$timer.Add_Tick({ $form.Close() })
$timer.Start()
try { [System.Media.SystemSounds]::Exclamation.Play() } catch { }
[void]$form.ShowDialog()
`

let popupScriptPath = null
function ensurePopupScript() {
  if (popupScriptPath !== null) return popupScriptPath
  try {
    const path = join(tmpdir(), 'dsh-notification-center-popup.ps1')
    writeFileSync(path, POPUP_SCRIPT, 'utf8')
    popupScriptPath = path
    return path
  } catch (_) {
    return null
  }
}

export default {
  name: 'dsh-notification-center',
  inject: ['webServer'],
  apply(ctx) {
    // ---- in-memory completion queue (JSON-safe records only) ----
    // Ids start from the current timestamp: the queue belongs to one plugin
    // instance, so a reload that restarted the counter at 0 would leave every
    // page's `lastId` ahead of the new ids and silently filter out all records
    // produced afterwards.
    let seq = Date.now()
    const queue = []
    const MAX_QUEUE = 100
    let lastPollAt = 0
    let lastPollHadSession = null
    let lastNativeAt = 0
    // Diagnostics: last session events and last queued records (GET /dsh-notification-center/diag).
    const recentEvents = []
    const recentPushes = []
    const noteEvent = (event) => {
      try {
        const item = { t: String(event && event.type), at: Date.now() }
        if (event && event.data && typeof event.data.name === 'string') item.name = event.data.name
        recentEvents.push(item)
        if (recentEvents.length > 30) recentEvents.shift()
      } catch (_) { /* ignore */ }
    }

    /** Always-on-top host window; silent failure, never affects the queue or the page.
     *  Note: do NOT spawn with `detached: true` — a detached PowerShell cannot create
     *  the WinForms window and exits immediately with code 0, so the alert is silently
     *  lost. `windowsHide` only hides the console and is safe to keep. */
    const showNativeToast = (title, body) => {
      if (process.platform !== 'win32') return false
      const script = ensurePopupScript()
      if (script === null) return false
      const logPath = join(tmpdir(), 'dsh-notify-popup.log')
      const log = (line) => {
        try {
          const entry = `${new Date().toISOString()} ${line}\n`
          appendFileSync(logPath, entry)
          const size = statSync(logPath).size
          if (size > 512 * 1024) writeFileSync(logPath, entry) // keep the diagnostic log small
        } catch (_) { /* ignore */ }
      }
      try {
        const child = spawn('powershell.exe', [
          '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
          '-File', script,
          '-Title', String(title || 'DeepSeek Harness'),
          '-Body', String(body || ''),
          '-Seconds', '10',
        ], { stdio: 'ignore', windowsHide: true })
        log(`spawn pid=${child.pid} title=${JSON.stringify(String(title || ''))}`)
        child.on('exit', (code, signal) => log(`exit pid=${child.pid} code=${code} signal=${signal}`))
        child.on('error', (err) => log(`error pid=${child.pid} ${String(err && err.message)}`))
        child.unref()
        return true
      } catch (err) {
        log(`spawn-failed ${String(err && err.message)}`)
        return false
      }
    }

    /** Skip only what the user asked to keep silent (manual stops) plus very close
     *  duplicates; in `auto` mode also skip while the page keeps polling, because
     *  the page shows the browser notification itself there. */
    const shouldNotifyNatively = (rec) => {
      if (process.platform !== 'win32') return false
      if (rec.kind === 'turn' && rec.reason === 'manual') return false // 手动停止不提醒
      const now = Date.now()
      if (now - lastNativeAt < NATIVE_COOLDOWN_MS) return false
      if (NATIVE_POPUP_MODE === 'auto' && now - lastPollAt < NATIVE_SKIP_IF_CLIENT_POLLED_MS) return false
      return true
    }

    const push = (sessionId, kind, title, body, extra) => {
      seq += 1
      const rec = { id: seq, sessionId: sessionId || '', kind, title, body, at: Date.now() }
      if (extra && typeof extra === 'object') {
        for (const k of Object.keys(extra)) rec[k] = extra[k]
      }
      queue.push(rec)
      if (queue.length > MAX_QUEUE) queue.shift()
      recentPushes.push({ kind: rec.kind || '', title: rec.title || '', at: rec.at })
      if (recentPushes.length > 20) recentPushes.shift()
      if (shouldNotifyNatively(rec)) {
        lastNativeAt = Date.now()
        if (showNativeToast(rec.title, rec.body)) rec.nativeNotified = true
      }
    }

    // Turn ended: carry the durable stop reason so the client can decide
    // whether to notify (manual stop / interrupt are silent by default;
    // completion / error / max-tokens / blocked notify).
    const TURN_TITLES = {
      completed: '对话完成',
      error: '对话因错误停止',
      'max-tokens': '对话超长截断',
      blocked: '对话被阻塞',
      aborted: '对话已停止',
      interrupted: '对话已停止'
    }
    ctx.on('session/event', (session, event) => {
      if (!session || !event) return
      noteEvent(event)
      const sid = session.id ? String(session.id) : ''

      // Approvals are announced from the `approval/request` waterfall below, which
      // only runs when the session policy actually asks the user (`decide()` returns
      // immediately for `never`). Do NOT infer a wait from the approval/asked →
      // approval/decided gap: on an auto-decided tool call the two events can be
      // more than ten seconds apart, which would produce false alarms.

      // The model calls ask_user_question → it blocks until the user answers.
      // Notify immediately so the user knows a question is waiting.
      const toolName = event.type === 'tool/call' && event.data && typeof event.data.name === 'string' ? event.data.name : ''
      if (toolName === 'ask_user_question' || toolName === 'user_question' || toolName === 'ask_user') {
        let body = '模型正在向你提问'
        try {
          const args = JSON.parse(event.data.arguments || '{}')
          if (args && Array.isArray(args.questions) && args.questions.length) {
            const q = args.questions[0]
            body = String(q.question || q.header || '模型正在向你提问')
          }
        } catch (_) { /* keep fallback */ }
        push(sid, 'approval', '需要你的回答', body)
        return
      }

      if (event.type !== 'turn/end') return
      const data = event.data || {}
      const reason = data.reason || {}
      const rk = reason.kind ? String(reason.kind) : 'other'
      let abortCause = ''
      if (rk === 'aborted') {
        abortCause = reason.reason && reason.reason.kind ? String(reason.reason.kind) : ''
      }
      const title = TURN_TITLES[rk] || '对话已停止'
      let sessionTitle = ''
      try {
        const st = ctx.get('sessionTitle')
        if (st && session) {
          const snap = st.get(session)
          if (snap && typeof snap.title === 'string' && snap.title) sessionTitle = String(snap.title)
        }
      } catch (_) { /* keep empty */ }
      // Title the notification by the session (so you know which conversation),
      // and put the event description in the body.
      if (sessionTitle) push(sid, 'turn', sessionTitle, title, { reason: rk, abortCause })
      else push(sid, 'turn', title, sid, { reason: rk, abortCause })
    })

    // The model asks for permission / approval — the user needs to act now.
    // Waterfall: observe, record, and ALWAYS continue the chain.
    ctx.on('approval/request', (req, next) => {
      try {
        let sid = ''
        let body = '模型正在等待你的批准'
        if (req) {
          if (req.agent && req.agent.id) sid = String(req.agent.id)
          const parts = []
          if (req.toolName) parts.push(String(req.toolName))
          if (req.reason) parts.push(String(req.reason))
          if (parts.length) body = '等待批准: ' + parts.join(' · ')
        }
        push(sid, 'approval', '需要你的批准', body)
      } catch (_) { /* never break the approval chain */ }
      return next()
    })

    // Subagent (subtask) lifecycle. The parent session id must be captured at
    // `subagent/start`, while the child is guaranteed live: by the time
    // `subagent/end` fires the child may already be disposed (continuable
    // children settle after ownership release), so resolving it then fails.
    // Correlate start → end by the shared `runId`, mirroring the subagent
    // service's own start/end pairing. The correct parent link is the child
    // session header (`session.header.parentSession`), not `session.meta`.
    const subagentParents = new Map()
    ctx.on('subagent/start', (info) => {
      if (!info || !info.runId) return
      let sid = ''
      try {
        const agents = ctx.get('agents')
        if (agents) {
          // Local child: read the child session's parent link. The child is
          // guaranteed live here — subagent/start fires synchronously inside
          // the parent's delegation, before any disposal.
          if (typeof agents.get === 'function' && info.id) {
            const child = agents.get(info.id)
            if (child && child.session && child.session.header && child.session.header.parentSession) {
              sid = String(child.session.header.parentSession)
            }
          }
          // Remote child (local: false): its id is a parent-namespaced run id,
          // not a session in this process, so agents.get() misses. Fall back to
          // the initiating (parent) agent, which is the agent currently running
          // the delegation that just published this start.
          if (!sid && typeof agents.currentInitiator === 'function') {
            const initiator = agents.currentInitiator()
            if (initiator && initiator.id) sid = String(initiator.id)
          }
        }
      } catch (_) { /* keep fallback */ }
      if (sid) subagentParents.set(info.runId, sid)
    })
    ctx.on('subagent/end', (info) => {
      if (!info) return
      let sid = ''
      if (info.runId && subagentParents.has(info.runId)) {
        sid = subagentParents.get(info.runId)
        subagentParents.delete(info.runId)
      }
      if (!sid) return
      const reason = info.stopReason || 'settled'
      push(sid, 'subagent', '子任务完成', '子代理 ' + String(info.provider || 'subagent') + ' · ' + String(reason))
    })

    // Workflow run settled — attribute to the initiating (parent) agent when one
    // is live; otherwise drop it (covered by the subsequent turn/end completion).
    ctx.on('workflow/end', (info, result) => {
      if (!info) return
      let sid = ''
      try {
        const agents = ctx.get('agents')
        if (agents && typeof agents.currentInitiator === 'function') {
          const initiator = agents.currentInitiator()
          if (initiator && initiator.id) sid = String(initiator.id)
        }
      } catch (_) { /* keep fallback */ }
      if (!sid) return
      const name = info.meta && info.meta.name ? String(info.meta.name) : 'workflow'
      const reason = result && result.stopReason ? String(result.stopReason) : 'settled'
      push(sid, 'workflow', '任务完成 · Workflow', name + ' · ' + reason)
    })

    // Background job settled.
    const jobs = ctx.get('jobs')
    if (jobs && typeof jobs.onJobDone === 'function') {
      ctx.effect(() => jobs.onJobDone((snapshot, owner) => {
        if (!snapshot) return
        const ownerSid = owner && owner.id ? String(owner.id) : ''
        const snapSid = snapshot.ownerSession ? String(snapshot.ownerSession) : ''
        push(ownerSid || snapSid, 'job', '后台任务完成', snapshot.label || String(snapshot.id))
      }))
    }

    // JSON poll endpoint the browser client fetches every ~1.5s, plus a native
    // notification endpoint the client calls when it runs inside a packaged
    // shell (Electron/Tauri) where the HTML5 Notification permission is denied.
    // GET /dsh-notification-center/poll?session=<sessionId>&after=<lastId>
    // GET /dsh-notification-center/notify?title=<title>&body=<body>
    ctx.effect(() => ctx.webServer.register({
      kind: 'prefix',
      path: '/dsh-notification-center',
      handler: async (req, res) => {
        try {
          const url = new URL(req.url || '/', 'http://localhost')
          const pathname = url.pathname

          if (pathname === '/dsh-notification-center/notify') {
            const title = url.searchParams.get('title') || '通知中心'
            const body = url.searchParams.get('body') || ''
            try {
              // Native OS notification from the host process, unified across
              // Windows (SnoreToast), macOS (terminal-notifier) and Linux
              // (notify-send); appName sets the displayed app name on all three.
              const mod = await import('node-notifier')
              const notifier = mod.default || mod
              notifier.notify({ title, message: body, sound: false, appName: 'DeepSeek Harness' })
              res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: true }))
            } catch (e) {
              res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, error: String(e && e.message ? e.message : e) }))
            }
            return
          }

          if (pathname === '/dsh-notification-center/diag') {
            // Diagnostics: patch marker, page polling state, recent events/records.
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({
              ok: true,
              patch: 'host-popup-v3',
              popupMode: NATIVE_POPUP_MODE,
              platform: process.platform,
              lastPollAt,
              pollAgeMs: lastPollAt === 0 ? null : Date.now() - lastPollAt,
              lastPollHadSession,
              lastNativeAt,
              queueLength: queue.length,
              lastId: seq,
              recentEvents,
              recentPushes,
            }))
            return
          }

          if (pathname === '/dsh-notification-center/native-test') {
            const title = url.searchParams.get('title') || 'DSH 原生通知测试'
            const body = url.searchParams.get('body') || '来自宿主进程的 Windows 通知'
            const sent = showNativeToast(title, body)
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: sent, title, body }))
            return
          }

          // Exercises the whole alert path (push -> shouldNotifyNatively -> window),
          // i.e. exactly what a real completion does, without waiting for a turn.
          // GET /dsh-notification-center/push-test?title=&body=&kind=&reason=
          if (pathname === '/dsh-notification-center/push-test') {
            const title = url.searchParams.get('title') || '推送链路测试'
            const body = url.searchParams.get('body') || '这条记录走的是和真实完成相同的链路'
            const kind = url.searchParams.get('kind') || 'turn'
            const reason = url.searchParams.get('reason') || 'completed'
            push('', kind, title, body, { reason, abortCause: '' })
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: true, title, body, kind, reason }))
            return
          }

          const session = url.searchParams.get('session') || ''
          lastPollAt = Date.now()
          lastPollHadSession = session !== ''
          const after = Number(url.searchParams.get('after')) || 0
          const items = []
          for (const q of queue) {
            if (q.id > after && (!session || q.sessionId === session)) items.push(q)
          }
          const lastId = items.length ? items[items.length - 1].id : after
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ items, lastId }))
        } catch (e) {
          res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: String(e && e.message ? e.message : e) }))
        }
      }
    }))
  }
}
