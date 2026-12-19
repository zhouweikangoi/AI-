import { useMemo, useState } from 'react'
import type { Citation, Material } from './types'
import { emptyCitation } from './types'
import { formatBibtex, formatGB7714 } from './citations'

interface Props {
  material: Material
  onSave: (citation: Citation) => void
  onClose: () => void
  notify: (kind: 'ok' | 'err', text: string) => void
}

/** 文献引用信息编辑：补全后自动生成 GB/T 7714 与 BibTeX，可一键复制 */
export default function CitationEditor({ material, onSave, onClose, notify }: Props) {
  const [c, setC] = useState<Citation>(() => ({ ...emptyCitation(), ...(material.citation ?? {}) }))
  const [tab, setTab] = useState<'gbt' | 'bib'>('gbt')

  const set = (k: keyof Citation, v: string) => setC((prev) => ({ ...prev, [k]: v }))
  const filled = useMemo(() => ({ ...c, title: c.title || material.name }), [c, material.name])
  const gbt = useMemo(() => formatGB7714(filled), [filled])
  const bib = useMemo(() => formatBibtex(filled, 'material'), [filled])
  const preview = tab === 'gbt' ? gbt : bib

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(preview)
      notify('ok', tab === 'gbt' ? '已复制 GB/T 7714 引用' : '已复制 BibTeX 条目')
    } catch {
      notify('err', '复制失败，请手动选择文本复制')
    }
  }

  return (
    <div className="modal-overlay" role="dialog" aria-label="引用信息">
      <div className="modal-panel citation-modal">
        <header className="modal-head">
          <span className="modal-title">引用信息 · {material.name}</span>
          <button className="btn small danger" onClick={onClose}>关闭</button>
        </header>
        <div className="modal-body">
          <p className="hint-line">PDF 导入时会自动读取文件属性里的标题/作者；没读到的可在这里补全。信息只随任务同步，不会上传到第三方。</p>
          <div className="form-grid">
            <label className="field wide">
              <span>作者（多位用分号或逗号分隔）</span>
              <input value={c.authors} onChange={(e) => set('authors', e.target.value)} placeholder="如：周志华  或  Zhang, S.; Li, Y." />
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
              <span>来源（期刊 / 会议 / 出版社）</span>
              <input value={c.source} onChange={(e) => set('source', e.target.value)} placeholder="如：计算机学报 / 清华大学出版社" />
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
              <button className="btn small" onClick={() => void copy()}>复制当前格式</button>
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
