import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { copyFile, mkdir } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import type { Worker } from 'tesseract.js';
import { imagePixelSize } from './image-size';

const OCR_LANGS = ['rus', 'kaz', 'eng'];
const READ_TIMEOUT_MS = 90_000;
// A phone screenshot is 3–4 MP. OCR decodes the whole canvas in this process: measured +100 MB at 3.6 MP and
// +200 MB at 12 MP, so larger pictures (photos, crafted canvases) are skipped to keep the 384 MB container alive.
const MAX_OCR_PIXELS = 6_000_000;
// Receipts waiting to be read hold their files in memory: past either limit new ones are skipped (marked not checked).
const MAX_QUEUED = 20;
const MAX_QUEUED_BYTES = 24 * 1024 * 1024;
// A Kaspi receipt is one page; PDF parsing runs on the main thread, so never walk a long document.
const MAX_PDF_PAGES = 2;
/** The OCR worker holds ~100 MB; free it when no receipts arrive for a while. */
const WORKER_IDLE_MS = 2 * 60_000;

const UNPDF: string = 'unpdf';

interface PdfPage {
  getTextContent(): Promise<{ items: Array<{ str?: string; hasEOL?: boolean }> }>;
}
interface PdfDocument {
  numPages: number;
  getPage(n: number): Promise<PdfPage>;
  cleanup?(): Promise<void>;
}
interface UnpdfModule {
  getDocumentProxy(data: Uint8Array): Promise<PdfDocument>;
}

export interface ReceiptText {
  text: string;
  engine: 'pdf' | 'ocr';
}

/** Thrown when too many receipts are already waiting to be read. */
export class ReceiptReaderBusyError extends Error {
  constructor() {
    super('Receipt reader is busy');
  }
}

/** Env RECEIPT_OCR_ENABLED=false turns automatic reading off (for example on a low-memory server). */
export function receiptOcrEnabled(): boolean {
  return (process.env.RECEIPT_OCR_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
}

/**
 * Language data ships with the app (pinned npm packages), so OCR needs no network. Tesseract reads every
 * language from one folder, and each package keeps its own, so the files are gathered in a temp folder.
 */
async function bundledLangPath(): Promise<string> {
  const target = join(tmpdir(), 'taptamak-ocr-langs');
  await mkdir(target, { recursive: true });
  await Promise.all(
    OCR_LANGS.map((code) => {
      const dir = dirname(require.resolve(`@tesseract.js-data/${code}/package.json`));
      const file = `${code}.traineddata.gz`;
      return copyFile(join(dir, '4.0.0_best_int', file), join(target, file));
    }),
  );
  return target;
}

/** Turns a receipt file into text: the PDF text layer when there is one, OCR for images. One file at a time. */
@Injectable()
export class ReceiptReaderService implements OnModuleDestroy {
  private readonly logger = new Logger(ReceiptReaderService.name);
  private worker: Promise<Worker> | null = null;
  private idleTimer?: NodeJS.Timeout;
  private queue: Promise<unknown> = Promise.resolve();
  private queued = 0;
  private queuedBytes = 0;

  async onModuleDestroy(): Promise<void> {
    await this.stopWorker();
  }

  /**
   * Reads one receipt after the ones already queued. Returns 'stale' without reading when `stillWanted`
   * says the receipt was replaced meanwhile, null when it could not be read.
   */
  read(buffer: Buffer, mimetype: string, stillWanted?: () => Promise<boolean>): Promise<ReceiptText | null | 'stale'> {
    if (this.queued >= MAX_QUEUED || this.queuedBytes + buffer.length > MAX_QUEUED_BYTES) {
      return Promise.reject(new ReceiptReaderBusyError());
    }
    this.queued += 1;
    this.queuedBytes += buffer.length;
    const run = this.queue.then(async () => {
      try {
        if (stillWanted && !(await stillWanted())) return 'stale' as const;
        return await this.readNow(buffer, mimetype);
      } finally {
        this.queued -= 1;
        this.queuedBytes -= buffer.length;
      }
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async readNow(buffer: Buffer, mimetype: string): Promise<ReceiptText | null> {
    const job = mimetype === 'application/pdf' ? this.readPdf(buffer) : this.readImage(buffer);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), READ_TIMEOUT_MS);
    });
    const result = await Promise.race([job, timeout]);
    clearTimeout(timer);
    if (result === 'timeout') {
      this.logger.warn('Receipt reading timed out');
      await this.stopWorker();
      return null;
    }
    return result;
  }

  private async readPdf(buffer: Buffer): Promise<ReceiptText | null> {
    // unpdf ships ESM only; Node 22 loads it through require(), its types need a newer moduleResolution.
    const { getDocumentProxy } = (await import(UNPDF)) as UnpdfModule;
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    try {
      const pages: string[] = [];
      for (let n = 1; n <= Math.min(pdf.numPages, MAX_PDF_PAGES); n += 1) {
        const { items } = await (await pdf.getPage(n)).getTextContent();
        pages.push(items.map((item) => (item.str ?? '') + (item.hasEOL ? '\n' : ' ')).join(''));
      }
      return { text: pages.join('\n'), engine: 'pdf' };
    } finally {
      await pdf.cleanup?.().catch(() => undefined);
    }
  }

  private async readImage(buffer: Buffer): Promise<ReceiptText | null> {
    const size = imagePixelSize(buffer);
    if (!size || size.width * size.height > MAX_OCR_PIXELS) {
      this.logger.warn(`Receipt image skipped: ${size ? `${size.width}x${size.height}` : 'unknown format'}`);
      return null;
    }
    const worker = await this.getWorker();
    try {
      const { data } = await worker.recognize(buffer);
      return { text: data.text ?? '', engine: 'ocr' };
    } finally {
      this.armIdleTimer();
    }
  }

  private getWorker(): Promise<Worker> {
    clearTimeout(this.idleTimer);
    if (!this.worker) {
      this.worker = (async () => {
        const { createWorker, PSM } = await import('tesseract.js');
        const langPath = await bundledLangPath();
        const worker = await createWorker(OCR_LANGS, 1, { langPath, gzip: true, cacheMethod: 'none' });
        // Automatic page layout: the default single-block mode drops the large amount line on Kaspi receipts.
        await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
        return worker;
      })();
      this.worker.catch(() => {
        this.worker = null;
      });
    }
    return this.worker;
  }

  private armIdleTimer(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => void this.stopWorker(), WORKER_IDLE_MS);
    this.idleTimer.unref();
  }

  private async stopWorker(): Promise<void> {
    clearTimeout(this.idleTimer);
    const pending = this.worker;
    this.worker = null;
    if (!pending) return;
    try {
      await (await pending).terminate();
    } catch {
      // worker already gone
    }
  }
}
