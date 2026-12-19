import { useEffect, useRef, useState } from 'react'
import type { Material, TranscriptSegment } from './types'
import { formatSeconds } from './types'
import { fingerprint } from './db'
import { pickAudioName } from './ai'

interface SpeechResultLike { isFinal: boolean; 0: { transcript: string } }
interface SpeechEventLike { resultIndex: number; results: ArrayLike<SpeechResultLike> }
interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((e: SpeechEventLike) => void) | null
  onerror: ((e: { error?: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}
type SpeechCtor = new () => SpeechRecognitionLike

function getSpeechCtor(): SpeechCtor | null {
  const w = window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

interface Props {
  onSaved: (material: Material, blob: Blob) => void | Promise<void>
  onClose: () => void
}

/**
 * 课堂录音：边录边出转写（浏览器语音识别可用时），停止后保存为音频材料。
 * 录完可在录音面板里点击任意转写句回听原话，或配置模型后做整段 AI 转写。
 */
export default function Recorder({ onSaved, onClose }: Props) {
  const [phase, setPhase] = useState<'idle' | 'recording' | 'saving' | 'error'>('idle')
  const [elapsed, setElapsed] = useState(0)
  const [level, setLevel] = useState(0)
  const [live, setLive] = useState<TranscriptSegment[]>([])
  const [speechHint, setSpeechHint] = useState('')
  const [errMsg, setErrMsg] = useState('')

  const phaseRef = useRef(phase)
  phaseRef.current = phase
  const streamRef = useRef<MediaStream | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const startTsRef = useRef(0)
  const elapsedRef = useRef(0)
  const liveRef = useRef<TranscriptSegment[]>([])
  const speechRef = useRef<SpeechRecognitionLike | null>(null)
  const speechLastEndRef = useRef(0)
  const cancelledRef = useRef(false)
  const timerRef = useRef<number | null>(null)
  const rafRef = useRef<number | null>(null)
  const audioCtxRef = useRef<AudioContext | null>(null)

  const supportsSpeech = !!getSpeechCtor()

  const cleanupMedia = () => {
    if (timerRef.current !== null) { window.clearInterval(timerRef.current); timerRef.current = null }
    if (rafRef.current !== null) { cancelAnimationFrame(rafRef.current); rafRef.current = null }
    try { speechRef.current?.abort() } catch { /* 已停止 */ }
    speechRef.current = null
    try { audioCtxRef.current?.close() } catch { /* 忽略 */ }
    audioCtxRef.current = null
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
  }

  useEffect(() => {
    return () => {
      cancelledRef.current = true
      const rec = recorderRef.current
      if (rec && rec.state !== 'inactive') {
        try { rec.stop() } catch { /* 忽略 */ }
      }
      cleanupMedia()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const startSpeech = () => {
    const Ctor = getSpeechCtor()
    if (!Ctor) return
    try {
      const rec = new Ctor()
      rec.lang = 'zh-CN'
      rec.continuous = true
      rec.interimResults = false
      rec.onresult = (e) => {
        const elapsedNow = (Date.now() - startTsRef.current) / 1000
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i]
          if (!r.isFinal) continue
          const text = (r[0]?.transcript ?? '').trim()
          if (!text) continue
          const start = speechLastEndRef.current
          const end = Math.max(elapsedNow, start + 0.5)
          speechLastEndRef.current = end
          const seg: TranscriptSegment = {
            id: `live-${Date.now()}-${i}`, start, end, text,
          }
          liveRef.current = [...liveRef.current, seg]
          setLive([...liveRef.current])
        }
      }
      rec.onerror = (e) => {
        const code = e.error ?? ''
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          setSpeechHint('浏览器实时转写不可用（未授权或不可联网），录音会照常保存，之后可在面板里手动补转写或配置 AI 转写。')
        } else if (code !== 'no-speech' && code !== 'aborted') {
          setSpeechHint('实时转写中断，录音不受影响；保存后可手动补转写或用 AI 转写。')
        }
      }
      rec.onend = () => {
        // 浏览器会在一段静默后自动结束识别：还在录音就自动续上
        if (phaseRef.current === 'recording') {
          try { rec.start() } catch { /* 忽略重复启动 */ }
        }
      }
      rec.start()
      speechRef.current = rec
    } catch {
      setSpeechHint('实时转写启动失败，录音不受影响；保存后可手动补转写或用 AI 转写。')
    }
  }

  const start = async () => {
    setErrMsg('')
    setLive([])
    liveRef.current = []
    speechLastEndRef.current = 0
    setElapsed(0)
    elapsedRef.current = 0
    setLevel(0)
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('当前浏览器不支持录音')
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream
      const preferred = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg']
      const mimeType = preferred.find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) ?? ''
      const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
      recorderRef.current = rec
      chunksRef.current = []
      rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunksRef.current.push(e.data) }
      rec.onerror = () => {
        setPhase('error')
        setErrMsg('录音过程中出错，请重试')
        cleanupMedia()
      }
      rec.onstop = () => {
        if (cancelledRef.current) return
        const duration = elapsedRef.current
        const type = rec.mimeType || chunksRef.current[0]?.type || 'audio/webm'
        const blob = new Blob(chunksRef.current, { type })
        void (async () => {
          try {
            const fp = await fingerprint(blob)
            const material: Material = {
              id: crypto.randomUUID(), kind: 'audio', name: pickAudioName(),
              locator: { timestamp: 0 }, fingerprint: fp, fileId: crypto.randomUUID(),
              duration, transcript: liveRef.current, source: 'record',
            }
            await onSaved(material, blob)
          } catch (e) {
            setPhase('error')
            setErrMsg(e instanceof Error ? e.message : '保存录音失败')
          }
        })()
      }
      startTsRef.current = Date.now()
      setPhase('recording')
      rec.start(1000)
      timerRef.current = window.setInterval(() => {
        const sec = (Date.now() - startTsRef.current) / 1000
        elapsedRef.current = sec
        setElapsed(sec)
      }, 200)

      // 音量条
      try {
        const ctx = new AudioContext()
        audioCtxRef.current = ctx
        const src = ctx.createMediaStreamSource(stream)
        const analyser = ctx.createAnalyser()
        analyser.fftSize = 256
        src.connect(analyser)
        const buf = new Uint8Array(analyser.fftSize)
        const tick = () => {
          if (phaseRef.current !== 'recording') return
          analyser.getByteTimeDomainData(buf)
          let sum = 0
          for (let i = 0; i < buf.length; i++) {
            const v = (buf[i] - 128) / 128
            sum += v * v
          }
          setLevel(Math.min(1, Math.sqrt(sum / buf.length) * 5))
          rafRef.current = requestAnimationFrame(tick)
        }
        rafRef.current = requestAnimationFrame(tick)
      } catch { /* 音量指示失败不影响录音 */ }

      if (supportsSpeech) {
        setSpeechHint('')
        startSpeech()
      } else {
        setSpeechHint('当前浏览器不支持实时语音转写，录音会正常保存；保存后可在面板里手动补转写，或配置 AI 转写。')
      }
    } catch (e) {
      cleanupMedia()
      const name = (e as { name?: string })?.name
      setPhase('error')
      setErrMsg(name === 'NotAllowedError'
        ? '没有麦克风权限：请在浏览器地址栏允许使用麦克风后重试'
        : `无法开始录音：${e instanceof Error ? e.message : '未知错误'}`)
    }
  }

  const stop = () => {
    if (phaseRef.current !== 'recording') return
    setPhase('saving')
    elapsedRef.current = (Date.now() - startTsRef.current) / 1000
    if (timerRef.current !== null) { window.clearInterval(timerRef.current); timerRef.current = null }
    if (rafRef.current !== null) { cancelAnimationFrame(rafRef.current); rafRef.current = null }
    try { speechRef.current?.stop() } catch { /* 忽略 */ }
    speechRef.current = null
    try {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') recorderRef.current.stop()
    } catch { /* 忽略 */ }
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    setLevel(0)
  }

  const cancel = () => {
    cancelledRef.current = true
    try {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') recorderRef.current.stop()
    } catch { /* 忽略 */ }
    cleanupMedia()
    onClose()
  }

  return (
    <div className="recorder-overlay" role="dialog" aria-label="课堂录音">
      <div className="recorder-panel">
        <header className="recorder-head">
          <span className="recorder-title">课堂录音</span>
          <button className="btn small danger" onClick={cancel}>取消</button>
        </header>

        <div className="recorder-body">
          <div className={phase === 'recording' ? 'rec-dot recording' : 'rec-dot'} />
          <div className="rec-time">{formatSeconds(elapsed)}</div>
          <div className="rec-level" aria-hidden="true">
            {Array.from({ length: 18 }).map((_, i) => {
              const base = 0.18 + 0.5 * Math.abs(Math.sin(i * 1.7))
              const h = phase === 'recording' ? Math.max(4, Math.round((base * 0.5 + level * (0.4 + 0.6 * Math.abs(Math.sin(i * 0.9 + elapsed)))) * 56)) : 4
              return <span key={i} style={{ height: h }} />
            })}
          </div>

          {phase === 'idle' && (
            <p className="rec-hint">点「开始录音」，声音和转写会直接挂到当前任务上。</p>
          )}
          {phase === 'recording' && (
            <p className="rec-hint">{supportsSpeech ? '正在录音并实时转写（中文）…' : '正在录音…'}</p>
          )}
          {phase === 'saving' && <p className="rec-hint">正在保存录音…</p>}
          {phase === 'error' && <p className="rec-error">{errMsg}</p>}
          {speechHint && phase !== 'idle' && <p className="rec-warn">{speechHint}</p>}

          {live.length > 0 && (
            <div className="rec-live">
              <div className="rec-live-title">实时转写 · {live.length} 句</div>
              <ul>
                {live.slice(-4).map((s) => (
                  <li key={s.id}><span className="rec-live-time">{formatSeconds(s.start)}</span>{s.text}</li>
                ))}
              </ul>
            </div>
          )}
          {phase === 'recording' && live.length === 0 && supportsSpeech && (
            <p className="rec-live-wait">转写会在说完一句话后出现…</p>
          )}
        </div>

        <footer className="recorder-foot">
          {phase === 'idle' && (
            <button className="btn primary" onClick={() => void start()}>● 开始录音</button>
          )}
          {phase === 'recording' && (
            <button className="btn primary danger" onClick={stop}>■ 停止并保存</button>
          )}
          {phase === 'saving' && <button className="btn primary" disabled>保存中…</button>}
          {phase === 'error' && (
            <>
              <button className="btn primary" onClick={() => void start()}>重试</button>
              <button className="btn" onClick={onClose}>关闭</button>
            </>
          )}
          <p className="rec-foot-hint">录音保存在本机，开启接续后会自动同步到其他设备；换设备可点击转写句回听原话。</p>
        </footer>
      </div>
    </div>
  )
}
