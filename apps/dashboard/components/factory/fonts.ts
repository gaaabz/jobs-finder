import localFont from 'next/font/local';

export const geistSans = localFont({
  src: '../../app/fonts/geist-latin-wght-normal.woff2',
  weight: '100 900',
  variable: '--font-geist-sans',
  display: 'swap',
});
export const geistMono = localFont({
  src: '../../app/fonts/geist-mono-latin-wght-normal.woff2',
  weight: '100 900',
  variable: '--font-geist-mono',
  display: 'swap',
});
