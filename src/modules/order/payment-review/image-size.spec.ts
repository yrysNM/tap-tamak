import { imagePixelSize } from './image-size';

const png1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'base64',
);

describe('imagePixelSize', () => {
  it('reads PNG size from IHDR', () => {
    expect(imagePixelSize(png1x1)).toEqual({ width: 1, height: 1 });
  });

  it('reads a huge PNG canvas without decoding it', () => {
    const huge = Buffer.from(png1x1);
    huge.writeUInt32BE(30000, 16);
    huge.writeUInt32BE(30000, 20);
    expect(imagePixelSize(huge)).toEqual({ width: 30000, height: 30000 });
  });

  it('reads JPEG size from the frame header after other segments', () => {
    const jpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
      0xff, 0xc0, 0x00, 0x11, 0x08, 0x0a, 0xec, 0x05, 0x0a, 0x03, 0, 0, 0, 0,
    ]);
    expect(imagePixelSize(jpeg)).toEqual({ width: 1290, height: 2796 });
  });

  it('returns null for unknown data', () => {
    expect(imagePixelSize(Buffer.from('not an image at all, just text'))).toBeNull();
  });

});
