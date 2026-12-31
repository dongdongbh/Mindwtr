
const TINTED_TEXT_COLORS = [
    "primary",
    "info",
    "success",
    "warning",
    "destructive",
    "status-inbox",
    "status-next",
    "status-waiting",
    "status-someday",
    "status-reference",
    "status-done",
    "status-archived",
];

const MIN_TARGET = { 6: "max(1.5rem, 24px)" };

const tintedText = (name) => ({ opacityValue }) => (
    opacityValue === undefined || opacityValue.startsWith("var(")
        ? `var(--${name}-text, hsl(var(--${name})))`
        : `hsl(var(--${name}) / ${opacityValue})`
);

export default {
    darkMode: 'class',
    content: [
        "./index.html",
        "./data-folder.html",
        "./src/**/*.{js,ts,jsx,tsx}",
    ],
    theme: {
        borderRadius: {
            none: "0",
            sm: "0.125rem",
            DEFAULT: "var(--radius-control)",
            md: "var(--radius-control)",
            lg: "var(--radius-container)",
            xl: "var(--radius-container)",
            "2xl": "var(--radius-container)",
            full: "9999px",
        },
        extend: {
            spacing: {
                "row-pad": "var(--row-pad)",
                "nav-row": "var(--nav-row)",
                "project-row": "var(--project-row)",
                section: "var(--section-gap)",
                "card-gap": "var(--card-gap)",
                "settings-row": "max(8px, var(--row-pad))",
                "settings-block": "max(8px, var(--card-pad))",
            },
            height: MIN_TARGET,
            minHeight: MIN_TARGET,
            width: MIN_TARGET,
            minWidth: MIN_TARGET,
            textColor: Object.fromEntries(TINTED_TEXT_COLORS.map((name) => [name, tintedText(name)])),
            colors: {
                background: "hsl(var(--background))",
                foreground: "hsl(var(--foreground))",
                card: "hsl(var(--card))",
                "card-foreground": "hsl(var(--card-foreground))",
                popover: "hsl(var(--popover))",
                "popover-foreground": "hsl(var(--popover-foreground))",
                primary: "hsl(var(--primary))",
                "primary-foreground": "hsl(var(--primary-foreground))",
                secondary: "hsl(var(--secondary))",
                "secondary-foreground": "hsl(var(--secondary-foreground))",
                muted: "hsl(var(--muted))",
                "muted-foreground": "hsl(var(--muted-foreground))",
                accent: "hsl(var(--accent))",
                "accent-foreground": "hsl(var(--accent-foreground))",
                destructive: "hsl(var(--destructive))",
                "destructive-foreground": "hsl(var(--destructive-foreground))",
                success: "hsl(var(--success))",
                "success-foreground": "hsl(var(--success-foreground))",
                warning: "hsl(var(--warning))",
                "warning-foreground": "hsl(var(--warning-foreground))",
                "focus-star": "hsl(var(--focus-star))",
                "focus-star-outline": "hsl(var(--focus-star-outline))",
                info: "hsl(var(--info))",
                "info-foreground": "hsl(var(--info-foreground))",
                "status-inbox": "hsl(var(--status-inbox))",
                "status-next": "hsl(var(--status-next))",
                "status-waiting": "hsl(var(--status-waiting))",
                "status-someday": "hsl(var(--status-someday))",
                "status-reference": "hsl(var(--status-reference))",
                "status-done": "hsl(var(--status-done))",
                "status-archived": "hsl(var(--status-archived))",
                border: "hsl(var(--border))",
                divider: "hsl(var(--divider))",
                input: "hsl(var(--input))",
                ring: "hsl(var(--ring))",
            },
        },
    },
    plugins: [],
}
