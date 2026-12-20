// 端到端测试共享配置：不依赖某台电脑的用户名、临时目录或隐藏凭据文件。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
export const BASE = (process.env.E2E_BASE || 'http://127.0.0.1:8787').replace(/\/+$/, '')
export const SAMPLE_PDF = path.join(ROOT, 'samples', '机器学习导论-第三章.pdf')
export const SAMPLE_WAV = path.join(ROOT, 'samples', '课堂录音示例.wav')
export const OUT_DIR = process.env.E2E_OUT_DIR || path.join(os.tmpdir(), 'jixu-e2e')

fs.mkdirSync(OUT_DIR, { recursive: true })

// 真实模型验证必须显式开启并传入环境变量，默认绝不读取本机其他工具的凭据。
export function realAiSettings() {
  if (process.env.E2E_REAL_AI !== '1') return null
  const baseUrl = (process.env.E2E_AI_BASE_URL || '').replace(/\/+$/, '')
  const apiKey = process.env.E2E_AI_API_KEY || ''
  const model = process.env.E2E_AI_MODEL || 'deepseek-chat'
  if (!baseUrl || !apiKey) {
    throw new Error('E2E_REAL_AI=1 需要同时设置 E2E_AI_BASE_URL 与 E2E_AI_API_KEY')
  }
  return { baseUrl, apiKey, model }
}
