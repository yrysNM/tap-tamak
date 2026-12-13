import { ReceiptReaderBusyError, ReceiptReaderService } from './receipt-reader.service';

describe('ReceiptReaderService queue', () => {
  it('does not read a receipt that is no longer wanted', async () => {
    const service = new ReceiptReaderService();
    const readNow = jest.spyOn(service as any, 'readNow').mockResolvedValue({ text: 'x', engine: 'ocr' });
    expect(await service.read(Buffer.from('x'), 'image/png', async () => false)).toBe('stale');
    expect(readNow).not.toHaveBeenCalled();
  });

  it('refuses new receipts while 24 MB of files are already waiting, then accepts again', async () => {
    const service = new ReceiptReaderService();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    jest.spyOn(service as any, 'readNow').mockImplementation(async () => {
      await gate;
      return { text: 'x', engine: 'ocr' };
    });
    const big = Buffer.alloc(8 * 1024 * 1024);
    const first = [1, 2, 3].map(() => service.read(big, 'image/png'));
    await expect(service.read(Buffer.from('x'), 'image/png')).rejects.toBeInstanceOf(ReceiptReaderBusyError);
    release();
    await Promise.all(first);
    await expect(service.read(Buffer.from('x'), 'image/png')).resolves.toEqual({ text: 'x', engine: 'ocr' });
  });

  it('skips an image whose canvas is too large without starting OCR', async () => {
    const service = new ReceiptReaderService();
    const getWorker = jest.spyOn(service as any, 'getWorker');
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
      'base64',
    );
    png.writeUInt32BE(6300, 16);
    png.writeUInt32BE(6300, 20);
    expect(await service.read(png, 'image/png')).toBeNull();
    expect(getWorker).not.toHaveBeenCalled();
  });
});
