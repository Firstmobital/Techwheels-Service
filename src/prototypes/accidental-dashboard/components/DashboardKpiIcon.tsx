type KpiIconId = 'inflow' | 'trend' | 'vehicle' | 'check' | 'delivery' | 'rupee' | 'person' | 'shield'

const STROKE = 1.75

export function DashboardKpiIcon({ id }: { id: KpiIconId }) {
  const common = { width: 22, height: 22, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: STROKE, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }

  switch (id) {
    case 'inflow':
      return (
        <svg {...common}>
          <path d="M7 16V8M7 8l-3 3M7 8l3 3" />
          <path d="M17 8v8M17 16l3-3M17 16l-3-3" />
        </svg>
      )
    case 'trend':
      return (
        <svg {...common}>
          <path d="M4 18h16" />
          <path d="M6 14l4-5 4 3 5-7" />
        </svg>
      )
    case 'vehicle':
      return (
        <svg {...common}>
          <path d="M5 17h2M17 17h2" />
          <path d="M3 12h18l-2-5H5L3 12z" />
          <path d="M6 12v5h12v-5" />
        </svg>
      )
    case 'check':
      return (
        <svg {...common}>
          <path d="M6 12l4 4 8-8" />
        </svg>
      )
    case 'delivery':
      return (
        <svg {...common}>
          <path d="M12 4v12" />
          <path d="M8 12l4 4 4-4" />
          <path d="M5 20h14" />
        </svg>
      )
    case 'rupee':
      return (
        <svg {...common}>
          <path d="M6 5h12M6 9h9a4 4 0 0 1 0 8H6" />
          <path d="M6 13h10" />
        </svg>
      )
    case 'person':
      return (
        <svg {...common}>
          <circle cx="12" cy="8" r="3.5" />
          <path d="M5 20c0-3.5 3-6 7-6s7 2.5 7 6" />
        </svg>
      )
    case 'shield':
      return (
        <svg {...common}>
          <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z" />
        </svg>
      )
    default:
      return null
  }
}