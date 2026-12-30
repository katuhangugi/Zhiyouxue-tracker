/**
 * Screenshot Capture Utility
 * Captures screenshots of questions for help requests
 */

class ScreenshotCapture {
  constructor() {
    this.canvas = null;
    this.ctx = null;
  }

  /**
   * Capture screenshot of a DOM element
   * @param {HTMLElement} element - Element to capture
   * @param {Object} options - Capture options
   * @returns {Promise<string>} - Base64 encoded image
   */
  async captureElement(element, options = {}) {
    const {
      format = 'png',
      quality = 0.9,
      includeAnswers = true,
      scale = 2 // For high DPI displays
    } = options;

    try {
      // Use html2canvas library if available
      if (typeof html2canvas !== 'undefined') {
        return await this.captureWithHtml2Canvas(element, options);
      }
      
      // Fallback to native method
      return await this.captureNative(element, options);
      
    } catch (error) {
      console.error('Screenshot capture failed:', error);
      throw error;
    }
  }

  /**
   * Capture using html2canvas library
   */
  async captureWithHtml2Canvas(element, options) {
    const canvas = await html2canvas(element, {
      allowTaint: true,
      useCORS: true,
      backgroundColor: '#ffffff',
      scale: options.scale || 2,
      logging: false,
      imageTimeout: 15000
    });

    return canvas.toDataURL(`image/${options.format}`, options.quality);
  }

  /**
   * Native capture method (fallback)
   */
  async captureNative(element, options) {
    // Create canvas
    const rect = element.getBoundingClientRect();
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    
    const scale = options.scale || 2;
    canvas.width = rect.width * scale;
    canvas.height = rect.height * scale;
    
    ctx.scale(scale, scale);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, rect.width, rect.height);

    // Draw element content
    await this.drawElement(ctx, element);

    return canvas.toDataURL(`image/${options.format}`, options.quality);
  }

  /**
   * Draw element and its children to canvas
   */
  async drawElement(ctx, element) {
    const rect = element.getBoundingClientRect();
    
    // Draw background
    const bgColor = window.getComputedStyle(element).backgroundColor;
    if (bgColor && bgColor !== 'transparent') {
      ctx.fillStyle = bgColor;
      ctx.fillRect(0, 0, rect.width, rect.height);
    }

    // Draw text content
    const textNodes = this.getTextNodes(element);
    textNodes.forEach(node => {
      this.drawText(ctx, node);
    });

    // Draw images
    const images = element.querySelectorAll('img');
    for (const img of images) {
      await this.drawImage(ctx, img);
    }
  }

  /**
   * Get all text nodes in element
   */
  getTextNodes(element) {
    const textNodes = [];
    const walker = document.createTreeWalker(
      element,
      NodeFilter.SHOW_TEXT,
      null,
      false
    );

    let node;
    while (node = walker.nextNode()) {
      if (node.nodeValue.trim()) {
        textNodes.push(node);
      }
    }

    return textNodes;
  }

  /**
   * Draw text node to canvas
   */
  drawText(ctx, textNode) {
    const parent = textNode.parentElement;
    const rect = parent.getBoundingClientRect();
    const style = window.getComputedStyle(parent);

    ctx.font = `${style.fontSize} ${style.fontFamily}`;
    ctx.fillStyle = style.color;
    ctx.textBaseline = 'top';

    ctx.fillText(textNode.nodeValue.trim(), rect.left, rect.top);
  }

  /**
   * Draw image to canvas
   */
  async drawImage(ctx, img) {
    const rect = img.getBoundingClientRect();
    
    return new Promise((resolve) => {
      if (img.complete) {
        ctx.drawImage(img, rect.left, rect.top, rect.width, rect.height);
        resolve();
      } else {
        img.addEventListener('load', () => {
          ctx.drawImage(img, rect.left, rect.top, rect.width, rect.height);
          resolve();
        });
      }
    });
  }

  /**
   * Capture question by question number
   * Tries multiple selectors to find the question element
   */
  async captureQuestion(questionNumber, options = {}) {
    const selectors = [
      `.question-item[data-question="${questionNumber}"]`,
      `#question-${questionNumber}`,
      `.exercise-question:nth-child(${questionNumber})`,
      `.problem-${questionNumber}`,
      `[data-question-num="${questionNumber}"]`
    ];

    let element = null;
    for (const selector of selectors) {
      element = document.querySelector(selector);
      if (element) break;
    }

    if (!element) {
      throw new Error(`Question ${questionNumber} not found`);
    }

    return await this.captureElement(element, options);
  }

  /**
   * Capture multiple questions
   */
  async captureMultipleQuestions(questionNumbers, options = {}) {
    const screenshots = [];
    
    for (const num of questionNumbers) {
      try {
        const screenshot = await this.captureQuestion(num, options);
        screenshots.push({
          questionNumber: num,
          image: screenshot
        });
      } catch (error) {
        console.error(`Failed to capture question ${num}:`, error);
        screenshots.push({
          questionNumber: num,
          image: null,
          error: error.message
        });
      }
    }

    return screenshots;
  }

  /**
   * Capture full page
   */
  async captureFullPage(options = {}) {
    const body = document.body;
    const html = document.documentElement;

    const height = Math.max(
      body.scrollHeight,
      body.offsetHeight,
      html.clientHeight,
      html.scrollHeight,
      html.offsetHeight
    );

    const originalHeight = body.style.height;
    body.style.height = height + 'px';

    try {
      const screenshot = await this.captureElement(body, options);
      return screenshot;
    } finally {
      body.style.height = originalHeight;
    }
  }

  /**
   * Convert base64 to blob
   */
  base64ToBlob(base64, mimeType = 'image/png') {
    const byteString = atob(base64.split(',')[1]);
    const ab = new ArrayBuffer(byteString.length);
    const ia = new Uint8Array(ab);

    for (let i = 0; i < byteString.length; i++) {
      ia[i] = byteString.charCodeAt(i);
    }

    return new Blob([ab], { type: mimeType });
  }

  /**
   * Download screenshot
   */
  downloadScreenshot(base64, filename = 'screenshot.png') {
    const link = document.createElement('a');
    link.href = base64;
    link.download = filename;
    link.click();
  }

  /**
   * Upload screenshot to server
   */
  async uploadScreenshot(base64, endpoint, metadata = {}) {
    const blob = this.base64ToBlob(base64);
    const formData = new FormData();
    
    formData.append('screenshot', blob, 'question.png');
    formData.append('metadata', JSON.stringify(metadata));

    const response = await fetch(endpoint, {
      method: 'POST',
      body: formData,
      headers: {
        'Authorization': `Bearer ${this.getAuthToken()}`
      }
    });

    if (!response.ok) {
      throw new Error(`Upload failed: ${response.status}`);
    }

    return await response.json();
  }

  /**
   * Get auth token
   */
  getAuthToken() {
    return localStorage.getItem('authToken') || 
           sessionStorage.getItem('authToken') || 
           '';
  }

  /**
   * Compress screenshot
   */
  async compressScreenshot(base64, maxWidth = 1200, quality = 0.8) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');

        let width = img.width;
        let height = img.height;

        if (width > maxWidth) {
          height = (height * maxWidth) / width;
          width = maxWidth;
        }

        canvas.width = width;
        canvas.height = height;

        ctx.drawImage(img, 0, 0, width, height);
        
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = base64;
    });
  }
}

module.exports = new ScreenshotCapture();
