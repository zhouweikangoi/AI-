import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

type PdfjsModule = typeof import('pdfjs-dist')

let modPromise: Promise<PdfjsModule> | null = null

/** PDF 引擎体积较大，统一动态加载：只有真正用到 PDF 时才请求 */
export function getPdfjs(): Promise<PdfjsModule> {
  if (!modPromise) {
    modPromise = import('pdfjs-dist').then((mod) => {
      mod.GlobalWorkerOptions.workerSrc = workerUrl
      return mod
    })
  }
  return modPromise
}

export async function openPdf(blob: Blob): Promise<PDFDocumentProxy> {
  const pdfjs = await getPdfjs()
  const data = await blob.arrayBuffer()
  return await pdfjs.getDocument({ data }).promise
}

/** 读取 PDF 元数据里的标题/作者（导入时用于自动补全引用信息） */
export async function readPdfMeta(blob: Blob): Promise<{ title: string; author: string; pageCount: number }> {
  const doc = await openPdf(blob)
  try {
    let title = ''
    let author = ''
    try {
      const meta = await doc.getMetadata()
      const info = (meta.info ?? {}) as Record<string, unknown>
      if (typeof info.Title === 'string' && info.Title.trim()) title = info.Title.trim()
      if (typeof info.Author === 'string' && info.Author.trim()) author = info.Author.trim()
    } catch {
      // 元数据缺失不影响其他功能
    }
    return { title, author, pageCount: doc.numPages }
  } finally {
    void doc.cleanup()
  }
}

/** 读取某一页的原始文字（用于展示、检索与转写补充） */
export async function pageText(page: PDFPageProxy): Promise<string> {
  const content = await page.getTextContent()
  return content.items
    .map((it) => (typeof (it as { str?: unknown }).str === 'string' ? (it as { str: string }).str : ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}
