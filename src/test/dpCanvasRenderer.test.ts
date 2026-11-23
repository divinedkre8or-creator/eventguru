import { describe, it, expect } from "vitest";
import { calculateExportDimensions, calculateCoverCrop } from "../lib/dpCanvasRenderer";

describe("DP Canvas Renderer Math & Scaling Engine", () => {
  describe("calculateExportDimensions", () => {
    it("scales 500x500 square template to 1500x1500px (3x crisp export)", () => {
      const result = calculateExportDimensions(500, 500, 1500);
      expect(result.scale).toBe(3);
      expect(result.exportWidth).toBe(1500);
      expect(result.exportHeight).toBe(1500);
    });

    it("scales 420x746 9:16 story flyer to crisp 1500px width with exact ratio", () => {
      const result = calculateExportDimensions(420, 746, 1500);
      expect(result.scale).toBeCloseTo(3.5714, 3);
      expect(result.exportWidth).toBe(1500);
      expect(result.exportHeight).toBe(Math.round(746 * (1500 / 420))); // ~2664px
    });

    it("scales 480x600 4:5 portrait flyer to crisp 1500px width", () => {
      const result = calculateExportDimensions(480, 600, 1500);
      expect(result.scale).toBeCloseTo(3.125, 3);
      expect(result.exportWidth).toBe(1500);
      expect(result.exportHeight).toBe(1875);
    });

    it("enforces minimum scale of 2 even if targetWidth is small", () => {
      const result = calculateExportDimensions(1000, 1000, 1200);
      expect(result.scale).toBe(2);
      expect(result.exportWidth).toBe(2000);
      expect(result.exportHeight).toBe(2000);
    });

    it("handles zero or invalid base dimensions gracefully with 500px fallback", () => {
      const result = calculateExportDimensions(0, 0, 1500);
      expect(result.scale).toBe(3);
      expect(result.exportWidth).toBe(1500);
      expect(result.exportHeight).toBe(1500);
    });
  });

  describe("calculateCoverCrop (Mathematical Object-Fit: Cover)", () => {
    it("crops horizontal sides centered when image is wider than target frame", () => {
      // 16:9 photo (1920x1080) going into 1:1 square frame (200x200)
      const crop = calculateCoverCrop(1920, 1080, 200, 200);

      // Height should be fully used (1080), width should be cropped to match 1:1 (1080)
      expect(crop.sHeight).toBe(1080);
      expect(crop.sWidth).toBe(1080);
      // sx should be centered: (1920 - 1080) / 2 = 420
      expect(crop.sx).toBe(420);
      expect(crop.sy).toBe(0);

      // Verified: Aspect ratio of crop is 1080 / 1080 = 1.0 (exact match to target 200 / 200 = 1.0)
      expect(crop.sWidth / crop.sHeight).toBe(1);
    });

    it("crops vertical top and bottom centered when image is taller than target frame", () => {
      // 9:16 phone selfie (1080x1920) going into 1:1 circular/square frame (200x200)
      const crop = calculateCoverCrop(1080, 1920, 200, 200);

      // Width should be fully used (1080), height should be cropped to match 1:1 (1080)
      expect(crop.sWidth).toBe(1080);
      expect(crop.sHeight).toBe(1080);
      // sy should be centered: (1920 - 1080) / 2 = 420
      expect(crop.sx).toBe(0);
      expect(crop.sy).toBe(420);

      // Verified: Aspect ratio of crop is 1080 / 1080 = 1.0 (NO STRETCHING)
      expect(crop.sWidth / crop.sHeight).toBe(1);
    });

    it("preserves exact dimensions when aspect ratio matches target perfectly", () => {
      // 1:1 image into 1:1 frame
      const crop = calculateCoverCrop(800, 800, 200, 200);
      expect(crop.sWidth).toBe(800);
      expect(crop.sHeight).toBe(800);
      expect(crop.sx).toBe(0);
      expect(crop.sy).toBe(0);
    });

    it("handles 3:4 portrait photo going into rectangular 16:9 frame", () => {
      // 3:4 photo (1200x1600) into 16:9 frame (160x90)
      const crop = calculateCoverCrop(1200, 1600, 160, 90);
      const targetRatio = 160 / 90;

      // Crop aspect ratio must equal target aspect ratio
      expect(crop.sWidth / crop.sHeight).toBeCloseTo(targetRatio, 4);
      expect(crop.sx).toBe(0);
      expect(crop.sy).toBeGreaterThan(0);
    });

    it("handles zero or invalid dimensions without crashing", () => {
      const crop = calculateCoverCrop(0, 0, 100, 100);
      expect(crop.sWidth).toBe(0);
      expect(crop.sHeight).toBe(0);
    });
  });
});
