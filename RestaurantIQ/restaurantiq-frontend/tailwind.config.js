/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        navy: {
          50:  '#f1f5fa',
          100: '#e6edf5',
          200: '#b4c3d6', // quiet text on the navy sidebar
          500: '#3d5d86',
          600: '#2b4a72',
          700: '#1e3a5f', // ← primary brand
          800: '#1b3147',
          900: '#14283f', // sidebar
        },
        // The one warm accent, for chart marks and small marks (badge, alert
        // dot). Never a page or panel fill, and never text on white (3:1 contrast).
        accent: '#f26b21',
        ink: {
          DEFAULT: '#1f2733', // primary text
          2: '#4a5564',       // secondary text
          3: '#667080',       // muted / labels
        },
        line: {
          DEFAULT: '#e4e7ec', // hairline border
          2: '#eef0f3',       // lighter divider
        },
        surface: '#ffffff',
        canvas: '#f6f7f9',       // light-grey app background
        'canvas-warm': '#f7f6f3',
        // muted, professional data colors
        pos:  { DEFAULT: '#2f7a5b', bg: '#e9f1ec' }, // good / up
        neg:  { DEFAULT: '#a84837', bg: '#f4eae7' }, // bad / down
        warn: { DEFAULT: '#8a6414', bg: '#f6f0e1' }, // attention
      },
      fontFamily: {
        sans: ['Figtree', 'ui-sans-serif', 'system-ui', '-apple-system', 'sans-serif'],
      },
      // Radius follows component size. A nested shape takes its container's
      // radius minus the padding between them (8px control, 4px gap, 4px inside).
      // `full` is for circles, count badges, and switches, not buttons or tags.
      borderRadius: {
        sm: '4px',      // tags, checkboxes, chart marks
        DEFAULT: '6px', // small icon buttons, skeleton bars
        md: '8px',      // buttons, inputs, notices, boxes inside a card
        lg: '12px',     // cards, panels, tables
        xl: '16px',     // dialogs
      },
      boxShadow: {
        sm: '0 1px 2px rgba(20,40,63,.05)',
        DEFAULT: '0 1px 3px rgba(20,40,63,.07), 0 6px 16px rgba(20,40,63,.05)',
        panel: '0 4px 20px -2px rgba(20,40,63,.05)', // dashboard panels
        // dialogs and marketing media
        shot: '0 2px 6px rgba(20,40,63,.05), 0 16px 40px -16px rgba(20,40,63,.18)',
      },
      letterSpacing: {
        tightest: '-0.035em', // marketing headlines
        tighter: '-0.025em',  // section / card titles
      },
    },
  },
  plugins: [],
}
