// The terminal's colors: the desktop's on dark (mousse/src/renderer/lib/xtermTheme.ts), and their darker kin on light.
// The page shows through, so the background is see-through; its color still tells xterm what to keep text readable
// against, and programs that ask whether the terminal is dark or light.
import type { ITheme } from '@xterm/xterm'

const DARK: ITheme = {
  background: '#00000000',
  foreground: '#f0def1',
  cursor: '#c5a7d9',
  cursorAccent: '#1a1228',
  selectionBackground: 'rgba(138, 102, 182, 0.5)',
  black: '#1a1228',
  red: '#e07a8a',
  green: '#7ec99a',
  yellow: '#d4b06a',
  blue: '#7aa2f7',
  magenta: '#bc9cd4',
  cyan: '#73c5cf',
  white: '#f0def1',
  brightBlack: '#8f70b1',
  brightRed: '#f0a0ab',
  brightGreen: '#9eddb5',
  brightYellow: '#e8cc92',
  brightBlue: '#a4bffb',
  brightMagenta: '#e3cbeb',
  brightCyan: '#a5e1e8',
  brightWhite: '#f4e5f4',
}

const LIGHT: ITheme = {
  background: '#ffffff00',
  foreground: '#2a2333',
  cursor: '#7d57a8',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(138, 102, 182, 0.3)',
  black: '#2a2333',
  red: '#b3364c',
  green: '#23774a',
  yellow: '#8a6210',
  blue: '#2f5bc4',
  magenta: '#7d4aa3',
  cyan: '#1b7480',
  white: '#e9e3ee',
  brightBlack: '#776a86',
  brightRed: '#c94a60',
  brightGreen: '#2f8d5a',
  brightYellow: '#9d741d',
  brightBlue: '#4470d8',
  brightMagenta: '#935fba',
  brightCyan: '#268a97',
  brightWhite: '#ffffff',
}

export const terminalTheme = (): ITheme => (document.documentElement.dataset.theme === 'light' ? LIGHT : DARK)
