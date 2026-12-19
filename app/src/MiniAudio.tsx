import { useEffect, useMemo, useRef, useState } from 'react'
import type { Material } from './types'
import { formatSeconds } from './types'
import FloatingWindow from './FloatingWindow'

interface Props {
  blob: Blob
  material: Material
  startAt: number
  onExpand: (timestamp: number) => void
  onAnchorChange?: (timestamp: number) => void
  onClose: () => void
}

/** 悬浮小窗听录音：缩成小条浮在角落，当前转写句跟着播放走，点展开回到大面板 */
export default function MiniAudio({ blob, material, startAt, onExpand, onAnchorChange, onClose }: Props) {
  const audioRef = useRef<HTMLAudioElement>(null)
  const [url, setUrl] = useState('')
  const [playing, setPlaying] = useState(false)
  const [cur, setCur] = useState(startAt)
  const [duration, setDuration] = useState(material.duration ?? 0)

  const segs = useMemo(
    () => [...(material.transcript ?? [])].sort((a, b) => a.start - b.start),
    [material.transcript],
  )

  useEffect(() => {
    const u = URL.createObjectURL(blob)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [blob])

  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return
    const seek = () => {
      const d = Number.isFinite(audio.duration) ? audio.duration : (material.duration ?? 0)
      setDuration(d)
      if (startAt > 0) audio.currentTime = Math.min(startAt, Math.max(0, d - 0.1))
    }
    if (audio.readyState >= 1) seek()
    else audio.addEventListener('loadedmetadata', seek, { once: true })
    return () => audio.removeEventListener('loadedmetadata', seek)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url])

  const active = (() => {
    let found = null as (typeof segs)[number] | null
    for (const s of segs) {
      if (s.start - 0.08 <= cur) found = s
      else break
    }
    return found
  })()

  const toggle = () => {
    const audio = audioRef.current
    if (!audio) return
    if (audio.paused) void audio.play().catch(() => {})
    else audio.pause()
  }

  const jumpSeg = (dir: -1 | 1) => {
    const audio = audioRef.current
    if (!audio || !segs.length) return
    let idx = -1
    for (let i = 0; i < segs.length; i++) if (segs[i].start - 0.08 <= cur) idx = i
    const target = dir === 1
      ? segs[Math.min(segs.length - 1, idx + 1)]
      : segs[Math.max(0, idx - 1)]
    if (!target) return
    audio.currentTime = target.start
    setCur(target.start)
    onAnchorChange?.(Math.floor(target.start))
  }

  const handleExpand = () => {
    const audio = audioRef.current
    const t = audio?.currentTime ?? cur
    audio?.pause()
    onAnchorChange?.(Math.floor(t))
    onExpand(t)
  }

  const handleClose = () => {
    const audio = audioRef.current
    const t = audio?.currentTime ?? cur
    audio?.pause()
    onAnchorChange?.(Math.floor(t))
    onClose()
  }

  return (
    <FloatingWindow
      title="正在听录音"
      subtitle={material.name}
      width={360}
      className="mini-audio"
      actions={<button className="mini-win-btn text" onClick={handleExpand}>展开</button>}
      onClose={handleClose}
    >
      <audio
        ref={audioRef}
        src={url}
        preload="metadata"
        onTimeUpdate={(e) => setCur(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={(e) => {
          setPlaying(false)
          onAnchorChange?.(Math.floor(e.currentTarget.currentTime))
        }}
        onEnded={() => setPlaying(false)}
      />
      <div className="mini-audio-line">
        {active ? (
          <>
            <span className="mini-audio-time">{formatSeconds(active.start)}</span>
            <span className="mini-audio-text">{active.text || '（这一句还没有文字）'}</span>
          </>
        ) : (
          <span className="mini-audio-text muted">
            {segs.length ? '点播放，当前句子会在这里跟着走' : '这段录音还没有转写'}
          </span>
        )}
      </div>
      <div className="mini-audio-track">
        <div className="mini-audio-fill" style={{ width: `${duration > 0 ? Math.min(100, (cur / duration) * 100) : 0}%` }} />
        <input
          className="audio-range"
          type="range" min={0} max={Math.max(duration, 1)} step={0.1} value={Math.min(cur, Math.max(duration, 1))}
          onChange={(e) => {
            const v = Number(e.target.value)
            if (audioRef.current) audioRef.current.currentTime = v
            setCur(v)
          }}
          aria-label="播放进度"
        />
      </div>
      <div className="mini-audio-controls">
        <span className="mini-audio-cur">{formatSeconds(cur)} / {formatSeconds(duration)}</span>
        <div className="mini-audio-btns">
          <button className="btn small" onClick={() => jumpSeg(-1)} disabled={!segs.length}>上一句</button>
          <button className="btn small primary" onClick={toggle}>{playing ? '暂停' : '播放'}</button>
          <button className="btn small" onClick={() => jumpSeg(1)} disabled={!segs.length}>下一句</button>
        </div>
      </div>
    </FloatingWindow>
  )
}
