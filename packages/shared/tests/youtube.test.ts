import { describe, expect, it } from "vitest";
import { extractYouTubeVideoId } from "../src/youtube";

const VALID_ID = "dQw4w9WgXcQ";

describe("extractYouTubeVideoId", () => {
  it.each([
    `https://www.youtube.com/watch?v=${VALID_ID}`,
    `http://youtube.com/watch?v=${VALID_ID}&t=42s`,
    `https://m.youtube.com/watch?v=${VALID_ID}`,
    `https://music.youtube.com/watch?v=${VALID_ID}`,
    `https://youtube-nocookie.com/embed/${VALID_ID}`,
    `https://www.youtube.com/embed/${VALID_ID}?rel=0`,
    `https://www.youtube.com/shorts/${VALID_ID}`,
    `https://www.youtube.com/live/${VALID_ID}`,
    `https://youtu.be/${VALID_ID}`,
    `https://youtu.be/${VALID_ID}?si=abc`,
    `  https://YOUTUBE.COM/watch?v=${VALID_ID}  `,
  ])("extracts ID from valid URL %s", (url) => {
    expect(extractYouTubeVideoId(url)).toBe(VALID_ID);
  });

  it.each([
    "",
    "not-a-url",
    VALID_ID,
    `https://evil-youtube.com/watch?v=${VALID_ID}`,
    `https://youtube.com.evil.com/watch?v=${VALID_ID}`,
    `https://user:pass@youtube.com/watch?v=${VALID_ID}`,
    `https://user@youtu.be/${VALID_ID}`,
    `javascript:alert(1)//youtube.com/watch?v=${VALID_ID}`,
    `ftp://youtube.com/watch?v=${VALID_ID}`,
    `https://www.youtube.com/watch?v=${VALID_ID}&v=other123456`,
    `https://youtu.be/${VALID_ID}/extra`,
    `https://www.youtube.com/embed/${VALID_ID}/extra`,
    `https://www.youtube.com/playlist?list=${VALID_ID}`,
    "https://www.youtube.com/watch?v=short",
    "https://www.youtube.com/watch?v=toolong12345",
    "https://www.youtube.com/watch?v=bad!char123",
  ])("rejects invalid or spoofed input %s", (url) => {
    expect(extractYouTubeVideoId(url)).toBeNull();
  });
});
