import * as pdfjsLib from 'pdfjs-dist';

// Configure PDF.js worker via Vite-resolved module URL so client-side PDF rendering
// works reliably inside sandboxed iframes without relying on Chrome's blocked PDF plugin.
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).href;

export interface RenderedPdfPage {
  pageNumber: number;
  dataUrl: string;
  width: number;
  height: number;
}

export async function renderPdfBlobToImages(
  blob: Blob,
  scale = 2
): Promise<RenderedPdfPage[]> {
  const arrayBuffer = await blob.arrayBuffer();
  const data = new Uint8Array(arrayBuffer);

  const loadingTask = pdfjsLib.getDocument({ data });
  const pdf = await loadingTask.promise;

  const pages: RenderedPdfPage[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const viewport = page.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);

      const renderTask = page.render({
        canvas,
        viewport,
        background: '#ffffff',
      });
      await renderTask.promise;

      pages.push({
        pageNumber,
        dataUrl: canvas.toDataURL('image/png'),
        width: viewport.width,
        height: viewport.height,
      });

      page.cleanup();
      canvas.width = 0;
      canvas.height = 0;
    }
  } finally {
    await loadingTask.destroy();
  }

  return pages;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Prints the exact pages of the generated A4 PDF document using a clean srcdoc iframe.
 * This avoids loading a blob: PDF inside an iframe (which Chrome blocks inside embedded contexts).
 */
export function printRenderedPdfPages(
  pages: RenderedPdfPage[],
  documentTitle: string
): Promise<boolean> {
  return new Promise((resolve) => {
    if (pages.length === 0) {
      resolve(false);
      return;
    }

    const iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.position = 'fixed';
    iframe.style.left = '-9999px';
    iframe.style.top = '0';
    iframe.style.width = '210mm';
    iframe.style.height = '297mm';
    iframe.style.border = '0';
    iframe.style.opacity = '0';
    iframe.style.pointerEvents = 'none';

    const pagesHtml = pages
      .map(
        (page) =>
          `<div class="pdf-page"><img src="${page.dataUrl}" alt="Página ${page.pageNumber}" /></div>`
      )
      .join('');

    const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(documentTitle)}</title>
  <style>
    @page { size: A4 portrait; margin: 0; }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .pdf-page {
      width: 210mm;
      height: 297mm;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      page-break-after: always;
      break-after: page;
    }
    .pdf-page:last-child {
      page-break-after: auto;
      break-after: auto;
    }
    .pdf-page img {
      width: 100%;
      height: 100%;
      object-fit: contain;
      display: block;
    }
  </style>
</head>
<body>${pagesHtml}</body>
</html>`;

    const cleanup = () => {
      if (iframe.parentNode) {
        iframe.parentNode.removeChild(iframe);
      }
    };

    iframe.onload = () => {
      const win = iframe.contentWindow;
      const doc = iframe.contentDocument;
      if (!win || !doc) {
        cleanup();
        resolve(false);
        return;
      }

      const imgs = Array.from(doc.querySelectorAll('img'));
      const waitForImages = Promise.all(
        imgs.map((img) =>
          img.complete
            ? Promise.resolve()
            : new Promise<void>((res) => {
                img.onload = () => res();
                img.onerror = () => res();
              })
        )
      );

      waitForImages
        .then(() => {
          setTimeout(() => {
            try {
              win.focus();
              win.print();
              resolve(true);
            } catch {
              resolve(false);
            } finally {
              setTimeout(cleanup, 60000);
            }
          }, 120);
        })
        .catch(() => {
          cleanup();
          resolve(false);
        });
    };

    iframe.srcdoc = html;
    document.body.appendChild(iframe);
  });
}
