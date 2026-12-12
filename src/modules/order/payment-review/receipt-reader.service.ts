import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { join } from 'path';
import type { Worker } from 'tesseract.js';
import { imagePixelSize } from './image-size';

const OCR_LANGS = ['rus', 'kaz', 'eng'];
const READ_TIMEOUT_MS = 90_000;
// A phone screenshot is 3–4 MP; a small file with a huge canvas would exhaust the API container's memory.
const MAX_OCR_PIXELS = 40_000_000;
/** The OCR worker holds ~100 MB; free it when no receipts arrive for a while. */
const WORKER_IDLE_MS = 2 * 60_000;

const UNPDF: string = 'unpdf';

interface UnpdfModule {
  getDocumentProxy(data: Uint8Array): Promise<unknown>;
  extractText(pdf: unknown, options: { mergePages: true }): Promise<{ text: string | string[] }>;
}

export interface ReceiptText {
  text: string;
  engine: 'pdf' | 'ocr';
}

/** Env RECEIPT_OCR_ENABLED=false turns automatic reading off (for example on a low-memory server). */
export function receiptOcrEnabled(): boolean {
  return (process.env.RECEIPT_OCR_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
}

/** Turns a receipt file into text: the PDF text layer when there is one, OCR for images. One file at a time. */
@Injectable()
export class ReceiptReaderService implements OnModuleDestroy {
  private readonly logger = new Logger(ReceiptReaderService.name);
  private worker: Promise<Worker> | null = null;
  private idleTimer?: NodeJS.Timeout;
  private queue: Promise<unknown> = Promise.resolve();

  async onModuleDestroy(): Promise<void> {
    await this.stopWorker();
  }

  read(buffer: Buffer, mimetype: string): Promise<ReceiptText | null> {
    const run = this.queue.then(() => this.readNow(buffer, mimetype));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async readNow(buffer: Buffer, mimetype: string): Promise<ReceiptText | null> {
    const job = mimetype === 'application/pdf' ? this.readPdf(buffer) : this.readImage(buffer);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), READ_TIMEOUT_MS);
    });
    const result = await Promise.race([job, timeout]);
    clearTimeout(timer);
    if (result === null) {
      this.logger.warn('Receipt reading timed out');
      await this.stopWorker();
    }
    return result;
  }

  private async readPdf(buffer: Buffer): Promise<ReceiptText | null> {
    // unpdf ships ESM only; Node 22 loads it through require(), its types need a newer moduleResolution.
    const { extractText, getDocumentProxy } = (await import(UNPDF)) as UnpdfModule;
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    const { text } = await extractText(pdf, { mergePages: true });
    return { text: Array.isArray(text) ? text.join('\n') : text, engine: 'pdf' };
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
        const cachePath = process.env.RECEIPT_OCR_CACHE_DIR || join(process.cwd(), 'uploads', '.ocr-cache');
        const worker = await createWorker(OCR_LANGS, 1, { cachePath });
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
