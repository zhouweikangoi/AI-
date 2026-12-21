import { useEffect, useRef, useState } from 'react'
import { aiChat, type AiSettings } from './ai'

interface Props {
  settings: AiSettings
  onSave: (s: AiSettings) => void
  onClose: () => void
}

const PRESETS: { name: string; patch: Partial<AiSettings> }[] = [
  { name: 'DeepSeek（对话）', patch: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', asrBaseUrl: '', asrModel: '' } },
  { name: 'OpenAI', patch: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', asrBaseUrl: '', asrModel: 'whisper-1' } },
  { name: '硅基流动', patch: { baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct', asrBaseUrl: '', asrModel: '' } },
]

/** 模型设置：填一次即可让「下一步建议 / 问材料 / AI 转写」走真模型；不填则自动退回本地规则与检索 */
export default function AiSettingsModal({ settings, onSave, onClose }: Props) {
  const [s, setS] = useState<AiSettings>({ ...settings })
  const [showKey, setShowKey] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const firstFieldRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    firstFieldRef.current?.focus()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const patch = (p: Partial<AiSettings>) => setS((prev) => ({ ...prev, ...p }))

  const test = async () => {
    if (!s.apiKey.trim()) { setTestMsg({ ok: false, text: '先填 API Key' }); return }
    setTesting(true)
    setTestMsg(null)
    try {
      const reply = await aiChat(s, [{ role: 'user', content: '只回复四个字：连接成功' }], 0)
      setTestMsg({ ok: true, text: `连上了：${reply.trim().slice(0, 40)}` })
    } catch (e) {
      setTestMsg({ ok: false, text: e instanceof Error ? e.message : '连接失败' })
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="模型设置">
      <div className="modal-panel ai-modal">
        <header className="modal-head">
          <span className="modal-title">模型设置</span>
          <button className="btn small danger" onClick={onClose}>关闭</button>
        </header>
        <div className="modal-body">
          <p className="empty small">Key 只存在这台设备；不填也能用本地规则</p>
          <div className="preset-row">
            <span className="preset-label">快速填入</span>
            {PRESETS.map((p) => (
              <button key={p.name} className="btn small" onClick={() => patch(p.patch)}>{p.name}</button>
            ))}
          </div>

          <div className="form-grid">
            <label className="field wide">
              <span>接口地址</span>
              <input ref={firstFieldRef} value={s.baseUrl} onChange={(e) => patch({ baseUrl: e.target.value })} placeholder="https://api.deepseek.com/v1" />
            </label>
            <label className="field wide">
              <span>API Key</span>
              <div className="key-row">
                <input
                  type={showKey ? 'text' : 'password'}
                  value={s.apiKey}
                  onChange={(e) => patch({ apiKey: e.target.value })}
                  placeholder="sk-…" autoComplete="off" spellCheck={false}
                />
                <button className="btn small" onClick={() => setShowKey((v) => !v)}>{showKey ? '隐藏' : '显示'}</button>
              </div>
            </label>
            <label className="field">
              <span>模型名</span>
              <input value={s.model} onChange={(e) => patch({ model: e.target.value })} placeholder="deepseek-chat" />
            </label>
            <label className="field">
              <span>转写模型（可选）</span>
              <input value={s.asrModel} onChange={(e) => patch({ asrModel: e.target.value })} placeholder="whisper-1" />
            </label>
            <label className="field wide">
              <span>转写接口地址（可选）</span>
              <input value={s.asrBaseUrl} onChange={(e) => patch({ asrBaseUrl: e.target.value })} placeholder="https://api.openai.com/v1" />
            </label>
          </div>

          <p className="empty small">
            转写要单独填模型（如 whisper-1）：对话模型不提供语音转写接口。
            不填也能用「加一句」手动补转写。
          </p>

          {testMsg && <div className={testMsg.ok ? 'ai-test ok' : 'ai-test err'}>{testMsg.text}</div>}
        </div>
        <footer className="modal-foot">
          <button className="btn" onClick={() => void test()} disabled={testing}>{testing ? '测试中…' : '测试连接'}</button>
          <span className="grow" />
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" onClick={() => { onSave(s); onClose() }}>保存设置</button>
        </footer>
      </div>
    </div>
  )
}
