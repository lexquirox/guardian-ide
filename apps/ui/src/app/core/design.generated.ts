// GENERADO por scripts/design-tokens.mjs desde .guardian/design/design.yaml. No editar a mano.
export interface NavItem { id: string; label: string; icon: string; route: string; emphasized: boolean; }

export const NAVIGATION = {
  "style": "floating",
  "showLabels": false,
  "items": [
    {
      "emphasized": false,
      "id": "home",
      "label": "Inicio",
      "icon": "home",
      "route": "/inicio"
    },
    {
      "emphasized": false,
      "id": "proposals",
      "label": "Propuestas",
      "icon": "inbox",
      "route": "/propuestas"
    },
    {
      "emphasized": true,
      "id": "new",
      "label": "Nueva",
      "icon": "plus",
      "route": "/nueva"
    },
    {
      "emphasized": false,
      "id": "history",
      "label": "Historial",
      "icon": "history",
      "route": "/historial"
    },
    {
      "emphasized": false,
      "id": "settings",
      "label": "Ajustes",
      "icon": "settings",
      "route": "/ajustes"
    }
  ]
} as const satisfies { style: string; showLabels: boolean; items: readonly NavItem[] };

export interface ThemeOption { id: string; label: string; scheme: 'light' | 'dark' }
export const THEMES: readonly ThemeOption[] = [
  {
    "id": "sistema",
    "label": "Sistema",
    "scheme": "light"
  },
  {
    "id": "claro",
    "label": "Claro",
    "scheme": "light"
  },
  {
    "id": "oscuro",
    "label": "Oscuro",
    "scheme": "dark"
  },
  {
    "id": "medianoche",
    "label": "Medianoche",
    "scheme": "dark"
  },
  {
    "id": "alto-contraste",
    "label": "Alto contraste",
    "scheme": "light"
  }
];
export const DEFAULT_THEME = "sistema";

export const PREVIEWS = {
  "mobile": {
    "width": 390,
    "height": 844,
    "label": "iPhone 15"
  },
  "web": {
    "width": 1440,
    "height": 900
  }
} as const;
