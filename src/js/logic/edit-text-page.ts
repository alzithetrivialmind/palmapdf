import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';

import {
  getPDFDocument,
  readFileAsArrayBuffer,
  downloadFile,
  initializeIcons,
} from '../utils/helpers.ts';
import { loadPdfDocument } from '../utils/load-pdf-document.ts';
import { showLoader, hideLoader, showAlert } from '../ui.ts';

// Set worker source
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString();

interface TextBlock {
  id: string;
  text: string;
  x: number; // PDF points
  y: number; // PDF points
  width: number; // PDF points
  height: number; // PDF points
  fontSize: number; // PDF points
  fontName: string;
  pageIndex: number;
  originalText: string;
  screenX: number; // CSS pixels
  screenY: number; // CSS pixels
  screenFontSize: number; // CSS pixels
}

class ProEditor {
  private pdfBytes: Uint8Array | null = null;
  private pdfjsDoc: any = null;
  private pdfLibDoc: PDFDocument | null = null;
  private currentPageIndex = 0;
  private scale = 1.5;
  private textBlocks: TextBlock[] = [];
  private editedBlocks: Map<string, string> = new Map();
  private extractedPages: Set<number> = new Set();
  private activeTool: 'select' | 'text' = 'select';

  // DOM Elements
  private uploadScreen = document.getElementById(
    'upload-screen'
  ) as HTMLDivElement;
  private editorToolbar = document.getElementById(
    'editor-toolbar'
  ) as HTMLDivElement;
  private pageSidebar = document.getElementById(
    'page-sidebar'
  ) as HTMLDivElement;
  private editorContainer = document.getElementById(
    'editor-container'
  ) as HTMLDivElement;
  private pdfCanvas = document.getElementById(
    'pdf-render-canvas'
  ) as HTMLCanvasElement;
  private editorOverlay = document.getElementById(
    'editor-overlay'
  ) as HTMLDivElement;
  private pagesContainer = document.getElementById(
    'pages-container'
  ) as HTMLDivElement;
  private pageNumDisplay = document.getElementById(
    'page-num'
  ) as HTMLSpanElement;

  constructor() {
    this.initEventListeners();
    initializeIcons();
  }

  private setTool(tool: 'select' | 'text') {
    this.activeTool = tool;
    const selectBtn = document.getElementById('tool-select');
    const textBtn = document.getElementById('tool-text');

    if (tool === 'select') {
      selectBtn?.classList.add('bg-indigo-600', 'text-white');
      selectBtn?.classList.remove('text-gray-400');
      textBtn?.classList.remove('bg-indigo-600', 'text-white');
      textBtn?.classList.add('text-gray-400');
      this.editorOverlay.style.cursor = 'default';
    } else {
      textBtn?.classList.add('bg-indigo-600', 'text-white');
      textBtn?.classList.remove('text-gray-400');
      selectBtn?.classList.remove('bg-indigo-600', 'text-white');
      selectBtn?.classList.add('text-gray-400');
      this.editorOverlay.style.cursor = 'crosshair';
    }
  }

  private handleOverlayClick(e: MouseEvent) {
    if (this.activeTool !== 'text') return;
    if (e.target !== this.editorOverlay) return;

    const rect = this.editorOverlay.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const blockId = `new-block-${Date.now()}`;
    const fontSize =
      parseInt(
        (document.getElementById('font-size') as HTMLInputElement).value
      ) || 12;

    const block: TextBlock = {
      id: blockId,
      text: 'New Text',
      originalText: '',
      x: x / this.scale,
      y: (this.pdfCanvas.height - y) / this.scale, // Rough conversion
      width: 100,
      height: fontSize,
      fontSize: fontSize,
      fontName: 'Helvetica',
      pageIndex: this.currentPageIndex,
      screenX: x,
      screenY: y,
      screenFontSize: fontSize * this.scale,
    };

    this.textBlocks.push(block);
    this.editedBlocks.set(blockId, 'New Text');

    this.renderEditableBlock(block);
  }

  private renderEditableBlock(block: TextBlock) {
    const editable = document.createElement('div');
    editable.className = 'text-item-editable';
    editable.contentEditable = 'true';
    editable.id = block.id;
    editable.style.left = `${block.screenX}px`;
    editable.style.top = `${block.screenY}px`;
    editable.style.minWidth = `50px`;
    editable.style.fontSize = `${block.screenFontSize}px`;
    editable.innerText = block.text;

    editable.onblur = () => {
      const text = editable.innerText;
      const existingIdx = this.textBlocks.findIndex((b) => b.id === block.id);
      if (existingIdx !== -1) {
        const target = this.textBlocks[existingIdx];
        if (text !== target.originalText) {
          this.editedBlocks.set(block.id, text);
          target.text = text;
        } else {
          this.editedBlocks.delete(block.id);
          target.text = text;
        }
      }
    };

    this.editorOverlay.appendChild(editable);
    editable.focus();

    // Select all text
    const range = document.createRange();
    range.selectNodeContents(editable);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  }

  private initEventListeners() {
    const fileInput = document.getElementById('pdf-input') as HTMLInputElement;
    const dropZone = document.getElementById('drop-zone') as HTMLDivElement;

    console.log('ProEditor: Initializing listeners', { fileInput, dropZone });

    if (dropZone && fileInput) {
      dropZone.addEventListener('click', () => {
        console.log('ProEditor: Drop zone clicked');
        fileInput.click();
      });

      fileInput.addEventListener('change', (e) => {
        console.log('ProEditor: File input changed');
        this.handleFileUpload(e);
      });
    } else {
      console.error('ProEditor: Could not find upload elements');
    }

    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('border-indigo-400', 'bg-gray-800');
    });

    dropZone.addEventListener('dragleave', () => {
      dropZone.classList.remove('border-indigo-400', 'bg-gray-800');
    });

    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('border-indigo-400', 'bg-gray-800');
      const file = e.dataTransfer?.files[0];
      if (file && file.type === 'application/pdf') {
        this.processFile(file);
      }
    });

    document
      .getElementById('tool-select')
      ?.addEventListener('click', () => this.setTool('select'));
    document
      .getElementById('tool-text')
      ?.addEventListener('click', () => this.setTool('text'));

    this.editorOverlay.addEventListener('click', (e) =>
      this.handleOverlayClick(e)
    );

    document
      .getElementById('prev-page')
      ?.addEventListener('click', () => this.changePage(-1));
    document
      .getElementById('next-page')
      ?.addEventListener('click', () => this.changePage(1));
    document
      .getElementById('save-pdf')
      ?.addEventListener('click', () => this.savePdf());
    document
      .getElementById('back-to-upload')
      ?.addEventListener('click', () => location.reload());
  }

  private async handleFileUpload(e: Event) {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (file) {
      this.processFile(file);
    }
  }

  private async processFile(file: File) {
    showLoader('Loading PDF...');
    try {
      const arrayBuffer = await readFileAsArrayBuffer(file);
      if (!arrayBuffer) throw new Error('Failed to read file');

      this.pdfBytes = new Uint8Array(arrayBuffer);
      this.pdfjsDoc = await getPDFDocument(this.pdfBytes).promise;

      this.uploadScreen.classList.add('hidden');
      this.editorToolbar.classList.remove('hidden');
      this.pageSidebar.classList.remove('hidden');
      this.editorContainer.classList.remove('hidden');

      await this.renderThumbnails();
      await this.renderCurrentPage();
    } catch (error) {
      console.error('Error processing PDF:', error);
      showAlert('Error', 'Failed to load PDF document.');
    } finally {
      hideLoader();
    }
  }

  private async renderThumbnails() {
    this.pagesContainer.innerHTML =
      '<div class="text-xs text-gray-500 p-2">Loading thumbnails...</div>';
    const fragments = document.createDocumentFragment();

    for (let i = 0; i < this.pdfjsDoc.numPages; i++) {
      const page = await this.pdfjsDoc.getPage(i + 1);
      const viewport = page.getViewport({ scale: 0.2 });

      const thumbWrapper = document.createElement('div');
      thumbWrapper.className = `page-sidebar-item cursor-pointer p-2 border-2 border-gray-700 rounded-lg text-center ${i === this.currentPageIndex ? 'active' : ''}`;
      thumbWrapper.onclick = () => {
        this.currentPageIndex = i;
        this.renderCurrentPage();
        this.updateSidebarActive();
      };

      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      canvas.className = 'w-full h-auto mb-1';

      await page.render({
        canvasContext: canvas.getContext('2d')!,
        viewport: viewport,
      }).promise;

      const pageLabel = document.createElement('span');
      pageLabel.className = 'text-xs text-gray-400';
      pageLabel.textContent = `Page ${i + 1}`;

      thumbWrapper.appendChild(canvas);
      thumbWrapper.appendChild(pageLabel);
      fragments.appendChild(thumbWrapper);
    }
    this.pagesContainer.innerHTML = '';
    this.pagesContainer.appendChild(fragments);
  }

  private updateSidebarActive() {
    const items = this.pagesContainer.querySelectorAll('.page-sidebar-item');
    items.forEach((item, index) => {
      if (index === this.currentPageIndex) {
        item.classList.add('active');
      } else {
        item.classList.remove('active');
      }
    });
  }

  private async renderCurrentPage() {
    showLoader('Rendering page...');
    try {
      const page = await this.pdfjsDoc.getPage(this.currentPageIndex + 1);
      const viewport = page.getViewport({ scale: this.scale });

      this.pdfCanvas.width = viewport.width;
      this.pdfCanvas.height = viewport.height;
      const context = this.pdfCanvas.getContext('2d')!;

      await page.render({
        canvasContext: context,
        viewport: viewport,
      }).promise;

      this.pageNumDisplay.textContent = `${this.currentPageIndex + 1} / ${this.pdfjsDoc.numPages}`;

      // Update Toolbar buttons
      (document.getElementById('prev-page') as HTMLButtonElement).disabled =
        this.currentPageIndex === 0;
      (document.getElementById('next-page') as HTMLButtonElement).disabled =
        this.currentPageIndex === this.pdfjsDoc.numPages - 1;

      await this.extractAndRenderText(page, viewport);
    } catch (error) {
      console.error('Error rendering page:', error);
    } finally {
      hideLoader();
    }
  }

  private async extractAndRenderText(page: any, viewport: any) {
    this.editorOverlay.innerHTML = '';

    if (!this.extractedPages.has(this.currentPageIndex)) {
      const textContent = await page.getTextContent();

      textContent.items.forEach((item: any, index: number) => {
        if (!item.str.trim()) return;

        const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
        const fontSize = Math.sqrt(tx[0] * tx[0] + tx[1] * tx[1]);
        const blockId = `block-${this.currentPageIndex}-${index}`;

        const pdfX = item.transform[4];
        const pdfY = item.transform[5];
        const pdfFontSize = Math.sqrt(
          item.transform[0] * item.transform[0] +
            item.transform[1] * item.transform[1]
        );

        const block: TextBlock = {
          id: blockId,
          text: item.str,
          originalText: item.str,
          x: pdfX,
          y: pdfY,
          width: item.width,
          height: pdfFontSize,
          fontSize: pdfFontSize,
          fontName: item.fontName,
          pageIndex: this.currentPageIndex,
          screenX: tx[4],
          screenY: tx[5] - fontSize,
          screenFontSize: fontSize,
        };

        this.textBlocks.push(block);
      });
      this.extractedPages.add(this.currentPageIndex);
    }

    // Render all blocks for this page
    this.textBlocks
      .filter((b) => b.pageIndex === this.currentPageIndex)
      .forEach((block) => this.renderEditableBlock(block));
  }

  private changePage(delta: number) {
    const next = this.currentPageIndex + delta;
    if (next >= 0 && next < this.pdfjsDoc.numPages) {
      this.currentPageIndex = next;
      this.renderCurrentPage();
      this.updateSidebarActive();
    }
  }

  private async savePdf() {
    if (!this.pdfBytes) return;

    showLoader('Baking your changes...');
    try {
      const pdfDoc = await PDFDocument.load(this.pdfBytes);

      const fonts = {
        Helvetica: await pdfDoc.embedFont(StandardFonts.Helvetica),
        'Times-Roman': await pdfDoc.embedFont(StandardFonts.TimesRoman),
        Courier: await pdfDoc.embedFont(StandardFonts.Courier),
      };

      const selectedFontKey = (
        document.getElementById('font-family') as HTMLSelectElement
      ).value;
      const defaultFont = (fonts as any)[selectedFontKey] || fonts['Helvetica'];

      // Group edits by page
      const pageEdits = new Map<number, TextBlock[]>();
      this.textBlocks.forEach((block) => {
        if (this.editedBlocks.has(block.id)) {
          const edits = pageEdits.get(block.pageIndex) || [];
          edits.push(block);
          pageEdits.set(block.pageIndex, edits);
        }
      });

      for (const [pageIndex, blocks] of pageEdits.entries()) {
        const page = pdfDoc.getPage(pageIndex);

        for (const block of blocks) {
          // 1. Draw whiteout box
          // Offset y down slightly to cover descenders, and increase height
          page.drawRectangle({
            x: block.x - 2,
            y: block.y - block.height * 0.2,
            width: (block.width || 10) + 4,
            height: block.height * 1.2,
            color: rgb(1, 1, 1),
          });

          // 2. Draw new text
          page.drawText(block.text, {
            x: block.x,
            y: block.y,
            size: block.fontSize,
            font: defaultFont,
            color: rgb(0, 0, 0),
          });
        }
      }

      const savedBytes = await pdfDoc.save();
      downloadFile(
        new Blob([savedBytes.buffer as ArrayBuffer], {
          type: 'application/pdf',
        }),
        'PalmaPDF_Edited.pdf'
      );
      showAlert('Success', 'PDF saved successfully!');
    } catch (error) {
      console.error('Error saving PDF:', error);
      showAlert('Error', 'Failed to save PDF.');
    } finally {
      hideLoader();
    }
  }
}

// Initialize on load
document.addEventListener('DOMContentLoaded', () => {
  try {
    new ProEditor();
    console.log('ProEditor initialized successfully');
  } catch (error) {
    console.error('Failed to initialize ProEditor:', error);
  }
});
