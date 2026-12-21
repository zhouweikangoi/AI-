import { useEffect, useMemo, useRef, useState } from 'react'
import type { Citation, Material } from './types'
import { emptyCitation } from './types'
import { formatBibtex, formatGB7714 } from './citations'
import { copyText } from './platform'

interface Props {
  material: Material
  onSave: (citation: Citation) => void
  onClose: () => void
  notify: (kind: 'ok' | 'err', text: string) => void
}

/** 文献引用信息编辑：补全后自动生成 GB/T 7714 与 BibTeX，可复制 */
export default function CitationEditor({ material, onSave, onClose, notify }: Props) {
  const [c, setC] = useState<Citation>(() => ({ ...emptyCitation(), ...(material.citation ?? {}) }))
  const [tab, setTab] = useState<'gbt' | 'bib'>('gbt')
  const firstFieldRef = useRef<HTMLInputElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  // Esc 关闭、初始焦点落在第一个字段，关闭后焦点回到触发按钮
  useEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null
    firstFieldRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      closeRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (prev?.isConnected) requestAnimationFrame(() => prev.focus())
    }
  }, [])

  const set = (k: keyof Citation, v: string) => setC((prev) => ({ ...prev, [k]: v }))
  const filled = useMemo(() => ({ ...c, title: c.title || material.name }), [c, material.name])
  const gbt = useMemo(() => formatGB7714(filled), [filled])
  const bib = useMemo(() => formatBibtex(filled, 'material'), [filled])
  const preview = tab === 'gbt' ? gbt : bib

  const copy = async () => {
    const r = await copyText(preview)
    notify(r === 'ok' ? 'ok' : 'err',
      r === 'ok' ? '已复制' : '浏览器不让写剪贴板，请手动选中复制')
  }

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="引用信息">
      <div className="modal-panel citation-modal">
        <header className="modal-head">
          <span className="modal-title">引用信息 · {material.name}</span>
          <button className="btn small danger" onClick={onClose}>关闭</button>
        </header>
        <div className="modal-body">
          <div className="form-grid">
            <label className="field wide">
              <span>作者（多人用分号隔开）</span>
              <input ref={firstFieldRef} value={c.authors} onChange={(e) => set('authors', e.target.value)} placeholder="如：周志华  或  Zhang, S.; Li, Y." />
            </label>
            <label className="field wide">
              <span>标题</span>
              <input value={c.title} onChange={(e) => set('title', e.target.value)} placeholder={material.name.replace(/\.pdf$/i, '')} />
            </label>
            <label className="field">
              <span>年份</span>
              <input value={c.year} onChange={(e) => set('year', e.target.value)} placeholder="2024" />
            </label>
            <label className="field">
              <span>来源</span>
            <input value={c.source} onChange={(e) => set('source', e.target.value)} placeholder="如：计算机学报 / 某出版社" />
            </label>
            <label className="field">
              <span>DOI</span>
              <input value={c.doi ?? ''} onChange={(e) => set('doi', e.target.value)} placeholder="10.xxxx/xxxxx" />
            </label>
            <label className="field">
              <span>URL</span>
              <input value={c.url ?? ''} onChange={(e) => set('url', e.target.value)} placeholder="https://…" />
            </label>
          </div>

          <div className="cite-preview">
            <div className="cite-tabs">
              <button className={tab === 'gbt' ? 'cite-tab active' : 'cite-tab'} onClick={() => setTab('gbt')}>GB/T 7714</button>
              <button className={tab === 'bib' ? 'cite-tab active' : 'cite-tab'} onClick={() => setTab('bib')}>BibTeX</button>
              <button className="btn small" onClick={() => void copy()}>复制</button>
            </div>
            <pre className="cite-pre">{preview}</pre>
          </div>
        </div>
        <footer className="modal-foot">
          <button className="btn" onClick={onClose}>取消</button>
          <button
            className="btn primary"
            onClick={() => {
              onSave({ ...c, title: c.title.trim() || material.name.replace(/\.pdf$/i, '') })
              onClose()
            }}
          >保存引用信息</button>
        </footer>
      </div>
    </div>
  )
}
