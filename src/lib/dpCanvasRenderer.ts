/**
 * High-Performance Native 2D Canvas Compositor for DP Flyers.
 *
 * Eliminates html2canvas DOM-scraping defects:
 * 1. Zero stretching: Employs exact mathematical object-cover image cropping.
 * 2. High fidelity: Renders at full ultra-crisp resolution (1080p+ minimum).
 * 3. Perfect masks: Native subpixel anti-aliased circular and rectangular clipping.
 * 4. Crisp typography: Native font rendering with auto-fit protection for long attendee names.
 */

export interface DpTemplateSettings {
  template_image_url: string;
  canvas_width: number;
  canvas_height: number;
  image_x: number;
  image_y: number;
  image_width: number;
  image_height: number;
  image_rounded: boolean;
  name_x: number;
  name_y: number;
  name_color: string;
  name_font_size: number;
  name_text_align?: string;
  name_font_family?: string;
  name_font_weight?: string;
  name_width?: number;
}

export interface RenderDpOptions {
  template: DpTemplateSettings;
  attendeePhotoUrl: string;
  attendeeName: string;
  targetWidth?: number; // Optional target export width in px (defaults to 1500)
}

/**
 * Loads an image with CORS handling and promise wrapper.
 */
function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";

    img.onload = () => resolve(img);
    img.onerror = (err) => {
      // In case crossOrigin fails on some origins, try without crossOrigin
      if (img.crossOrigin) {
        const retryImg = new Image();
        retryImg.onload = () => resolve(retryImg);
        retryImg.onerror = (fallbackErr) => reject(fallbackErr);
        retryImg.src = src;
      } else {
        reject(err);
      }
    };

    img.src = src;
  });
}

/**
 * Calculates export scale and target canvas dimensions to guarantee high-DPI quality.
 */
export function calculateExportDimensions(
  baseWidth: number,
  baseHeight: number,
  targetWidth = 1500
): { scale: number; exportWidth: number; exportHeight: number } {
  const cleanBaseWidth = Number(baseWidth) || 500;
  const cleanBaseHeight = Number(baseHeight) || 500;
  const scale = Math.max(2, targetWidth / cleanBaseWidth);

  return {
    scale,
    exportWidth: Math.round(cleanBaseWidth * scale),
    exportHeight: Math.round(cleanBaseHeight * scale),
  };
}

/**
 * Calculates exact source crop rectangle for object-fit: cover rendering.
 * Guarantees that neither aspect ratio nor orientation is ever distorted.
 */
export function calculateCoverCrop(
  imgWidth: number,
  imgHeight: number,
  destWidth: number,
  destHeight: number
): { sx: number; sy: number; sWidth: number; sHeight: number } {
  if (!imgWidth || !imgHeight || destWidth <= 0 || destHeight <= 0) {
    return { sx: 0, sy: 0, sWidth: 0, sHeight: 0 };
  }

  const imgRatio = imgWidth / imgHeight;
  const destRatio = destWidth / destHeight;

  let sx = 0;
  let sy = 0;
  let sWidth = imgWidth;
  let sHeight = imgHeight;

  if (imgRatio > destRatio) {
    // Source image is wider than target frame: crop horizontal overflow (centered)
    sWidth = imgHeight * destRatio;
    sx = (imgWidth - sWidth) / 2;
  } else {
    // Source image is taller than target frame: crop vertical overflow (centered)
    sHeight = imgWidth / destRatio;
    sy = (imgHeight - sHeight) / 2;
  }

  return { sx, sy, sWidth, sHeight };
}

/**
 * Draws an image with CSS object-fit: cover behavior mathematically onto a canvas context.
 * Guarantees that neither aspect ratio nor orientation is ever distorted.
 */
function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number,
  dy: number,
  dWidth: number,
  dHeight: number
) {
  const imgWidth = img.naturalWidth || img.width;
  const imgHeight = img.naturalHeight || img.height;

  const { sx, sy, sWidth, sHeight } = calculateCoverCrop(imgWidth, imgHeight, dWidth, dHeight);
  if (sWidth <= 0 || sHeight <= 0) return;

  ctx.drawImage(img, sx, sy, sWidth, sHeight, dx, dy, dWidth, dHeight);
}

/**
 * Renders the entire DP flyer to a native HTML5 Canvas and returns the canvas element.
 */
export async function renderDpToCanvas(options: RenderDpOptions): Promise<HTMLCanvasElement> {
  const { template, attendeePhotoUrl, attendeeName, targetWidth = 1500 } = options;

  // Base canvas dimensions from template (fallbacks if missing)
  const baseWidth = Number(template.canvas_width) || 500;
  const baseHeight = Number(template.canvas_height) || 500;

  // Compute export scale factor to guarantee 1080p+ crisp resolution
  // If targetWidth is 1500 and baseWidth is 500, scale is 3.0x
  const scale = Math.max(2, targetWidth / baseWidth);
  const exportWidth = Math.round(baseWidth * scale);
  const exportHeight = Math.round(baseHeight * scale);

  // 1. Create high-resolution export canvas
  const canvas = document.createElement("canvas");
  canvas.width = exportWidth;
  canvas.height = exportHeight;

  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) {
    throw new Error("Unable to obtain 2D canvas context for DP flyer rendering.");
  }

  // Configure high-quality smoothing for graphics
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  // Fill canvas with white base
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, exportWidth, exportHeight);

  // 2. Load background flyer graphic and attendee photo in parallel
  const [bgImg, photoImg] = await Promise.all([
    loadImage(template.template_image_url),
    loadImage(attendeePhotoUrl),
  ]);

  // Ensure custom web fonts are rendered
  if (document.fonts && document.fonts.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // Continue even if font loading times out
    }
  }

  // 3. Draw Background Flyer with cover math (prevents background stretching)
  drawCoverImage(ctx, bgImg, 0, 0, exportWidth, exportHeight);

  // 4. Calculate Attendee Photo Coordinates
  const destX = template.image_x * scale;
  const destY = template.image_y * scale;
  const destW = template.image_width * scale;
  const destH = template.image_height * scale;

  ctx.save();
  if (template.image_rounded) {
    // Perfect circular clipping
    const radius = Math.min(destW, destH) / 2;
    const centerX = destX + destW / 2;
    const centerY = destY + destH / 2;

    ctx.beginPath();
    ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
  } else {
    // Rectangular clipping
    ctx.beginPath();
    ctx.rect(destX, destY, destW, destH);
    ctx.closePath();
    ctx.clip();
  }

  // Draw attendee photo with exact aspect-ratio preservation
  drawCoverImage(ctx, photoImg, destX, destY, destW, destH);
  ctx.restore();

  // 5. Render Attendee Name with precise typographic positioning
  const trimmedName = (attendeeName || "").trim();
  if (trimmedName) {
    const boxX = template.name_x * scale;
    const boxY = template.name_y * scale;
    const boxWidth = (template.name_width || 300) * scale;
    const initialFontSize = (template.name_font_size || 26) * scale;
    const fontWeight = template.name_font_weight || "bold";
    const fontFamily = template.name_font_family || "Inter, sans-serif";
    const textAlign = (template.name_text_align || "center").toLowerCase();
    const textColor = template.name_color || "#FFFFFF";

    ctx.save();
    ctx.fillStyle = textColor;
    ctx.textBaseline = "top";

    // Set text alignment and compute horizontal anchor
    let textX = boxX;
    if (textAlign === "center") {
      ctx.textAlign = "center";
      textX = boxX + boxWidth / 2;
    } else if (textAlign === "right") {
      ctx.textAlign = "right";
      textX = boxX + boxWidth;
    } else {
      ctx.textAlign = "left";
      textX = boxX;
    }

    // Auto-fit font size if name is longer than the organizer's specified box
    let fontSize = initialFontSize;
    ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
    let textMetrics = ctx.measureText(trimmedName);

    if (boxWidth > 0 && textMetrics.width > boxWidth) {
      const fitRatio = boxWidth / textMetrics.width;
      // Allow scaling down up to 35% to maintain fit
      fontSize = Math.max(Math.round(initialFontSize * 0.65), Math.round(initialFontSize * fitRatio));
      ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
    }

    ctx.fillText(trimmedName, textX, boxY);
    ctx.restore();
  }

  return canvas;
}

/**
 * Convenience helper to render the flyer and trigger a browser download.
 */
export async function downloadDpFlyer(
  options: RenderDpOptions,
  filename: string
): Promise<void> {
  const canvas = await renderDpToCanvas(options);

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("Failed to export canvas to PNG blob."));
        return;
      }

      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.download = filename;
      link.href = url;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      // Clean up object URL after small timeout
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      resolve();
    }, "image/png");
  });
}
