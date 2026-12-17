import type { PointerType } from "./types.js";

export interface CursorPathSpec {
  d: string;
  fill?: string;
  stroke?: string;
  strokeWidth?: string;
  strokeLinejoin?: string;
  strokeLinecap?: string;
}

export interface CursorShapeSpec {
  hx: number;
  hy: number;
  viewBox: string;
  size: number;
  paths: CursorPathSpec[];
}

export type VisiblePointerType = Exclude<PointerType, "none">;

export const CURSOR_SHAPES: Record<VisiblePointerType, CursorShapeSpec> = {
  default: {
    hx: 4,
    hy: 2,
    viewBox: "0 0 24 24",
    size: 24,
    paths: [
      {
        d: "M4.5 2.5L4.5 19.5L9.1 15.2L12.4 21.7L14.9 20.4L11.6 13.9L17.6 13.9L4.5 2.5Z",
        fill: "#111827",
        stroke: "#ffffff",
        strokeWidth: "1.8",
        strokeLinejoin: "round",
      },
    ],
  },
  pointer: {
    hx: 9,
    hy: 2,
    viewBox: "0 0 24 24",
    size: 26,
    paths: [
      {
        d: "M9 3.2C9 2.3 9.7 1.7 10.5 1.7C11.3 1.7 12 2.3 12 3.2V9.3C12.3 8.9 12.8 8.7 13.4 8.7C14.1 8.7 14.7 9.1 15 9.7C15.3 9.3 15.8 9.1 16.4 9.1C17.1 9.1 17.7 9.5 18 10.1C18.3 9.8 18.7 9.7 19.1 9.7C20 9.7 20.7 10.4 20.7 11.3V15.3C20.7 18.8 18.1 21.5 14.6 21.5H12.4C10.4 21.5 8.8 20.5 7.6 18.8L4.9 14.6C4.4 13.8 4.6 12.8 5.3 12.2C6 11.7 7 11.8 7.6 12.5L9 14.1V3.2Z",
        fill: "#ffffff",
        stroke: "#111827",
        strokeWidth: "1.6",
        strokeLinejoin: "round",
        strokeLinecap: "round",
      },
    ],
  },
  grab: {
    hx: 12,
    hy: 12,
    viewBox: "0 0 24 24",
    size: 26,
    paths: [
      {
        d: "M7.5 12V6.3C7.5 5.5 8.1 4.9 8.9 4.9C9.7 4.9 10.3 5.5 10.3 6.3V10.5V4.4C10.3 3.6 10.9 3 11.7 3C12.5 3 13.1 3.6 13.1 4.4V10.5V5.1C13.1 4.3 13.7 3.7 14.5 3.7C15.3 3.7 15.9 4.3 15.9 5.1V11V7.2C15.9 6.4 16.5 5.8 17.3 5.8C18.1 5.8 18.7 6.4 18.7 7.2V14.8C18.7 18.4 16 21 12.4 21H11.2C9.2 21 7.6 20 6.5 18.2L4.3 14.5C3.9 13.8 4.1 12.8 4.8 12.3C5.5 11.8 6.5 12 7 12.7L7.5 13.4V12Z",
        fill: "#ffffff",
        stroke: "#111827",
        strokeWidth: "1.6",
        strokeLinejoin: "round",
        strokeLinecap: "round",
      },
    ],
  },
  grabbing: {
    hx: 12,
    hy: 12,
    viewBox: "0 0 24 24",
    size: 26,
    paths: [
      {
        d: "M7.4 12.4V9.4C7.4 8.5 8.1 7.8 9 7.8C9.8 7.8 10.4 8.3 10.5 9C10.7 8.2 11.4 7.6 12.2 7.6C13 7.6 13.7 8.2 13.8 9C14 8.3 14.6 7.8 15.4 7.8C16.2 7.8 16.9 8.4 17 9.2C17.2 8.7 17.7 8.4 18.3 8.4C19.2 8.4 19.9 9.1 19.9 10V14.6C19.9 18.2 17.3 20.8 13.7 20.8H11.6C9.5 20.8 7.8 19.7 6.6 17.9L4.8 15.1C4.3 14.3 4.6 13.3 5.3 12.8C6 12.3 6.9 12.5 7.4 13.1V12.4Z",
        fill: "#ffffff",
        stroke: "#111827",
        strokeWidth: "1.6",
        strokeLinejoin: "round",
        strokeLinecap: "round",
      },
      {
        d: "M10.5 9.2V12.4M13.8 9.2V12.4M17 9.5V12.6",
        fill: "none",
        stroke: "#111827",
        strokeWidth: "1.4",
        strokeLinecap: "round",
      },
    ],
  },
  text: {
    hx: 12,
    hy: 12,
    viewBox: "0 0 24 24",
    size: 24,
    paths: [
      {
        d: "M8.5 4H15.5M8.5 20H15.5M12 4V20",
        fill: "none",
        stroke: "#ffffff",
        strokeWidth: "4.2",
        strokeLinecap: "round",
      },
      {
        d: "M8.5 4H15.5M8.5 20H15.5M12 4V20",
        fill: "none",
        stroke: "#111827",
        strokeWidth: "2",
        strokeLinecap: "round",
      },
    ],
  },
  "ew-resize": {
    hx: 12,
    hy: 12,
    viewBox: "0 0 24 24",
    size: 24,
    paths: [
      {
        d: "M2.5 12L7.5 7.5V10.4H16.5V7.5L21.5 12L16.5 16.5V13.6H7.5V16.5L2.5 12Z",
        fill: "#111827",
        stroke: "#ffffff",
        strokeWidth: "1.6",
        strokeLinejoin: "round",
      },
    ],
  },
  "ns-resize": {
    hx: 12,
    hy: 12,
    viewBox: "0 0 24 24",
    size: 24,
    paths: [
      {
        d: "M12 2.5L16.5 7.5H13.6V16.5H16.5L12 21.5L7.5 16.5H10.4V7.5H7.5L12 2.5Z",
        fill: "#111827",
        stroke: "#ffffff",
        strokeWidth: "1.6",
        strokeLinejoin: "round",
      },
    ],
  },
  move: {
    hx: 12,
    hy: 12,
    viewBox: "0 0 24 24",
    size: 24,
    paths: [
      {
        d: "M12 2L15.2 5.5H13.2V10.8H18.5V8.8L22 12L18.5 15.2V13.2H13.2V18.5H15.2L12 22L8.8 18.5H10.8V13.2H5.5V15.2L2 12L5.5 8.8V10.8H10.8V5.5H8.8L12 2Z",
        fill: "#111827",
        stroke: "#ffffff",
        strokeWidth: "1.4",
        strokeLinejoin: "round",
      },
    ],
  },
};
