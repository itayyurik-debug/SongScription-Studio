/** @type {import('tailwindcss').Config} */
export default {
  content: [
    './index.html',
    './src/**/*.{js,ts,jsx,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        bg: '#0f1115',
        card: '#181b22',
        cardHover: '#1f2330',
        border: '#272a33',
        accent: '#6366f1', // indigo
        accentHover: '#4f46e5',
        cyan: '#22d3ee',
        cyanHover: '#06b6d4',
        text: '#f8fafc',
        textMuted: '#94a3b8',
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      borderRadius: {
        DEFAULT: '10px',
        md: '12px',
        lg: '16px',
      },
      boxShadow: {
        studio: '0 10px 30px -10px rgba(0,0,0,0.5)',
        glow: '0 0 20px rgba(99,102,241,0.15)',
      },
    },
  },
  plugins: [],
};
