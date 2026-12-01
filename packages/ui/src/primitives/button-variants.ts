import { cva, type VariantProps } from 'class-variance-authority'

export const buttonVariants = cva("group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent text-sm font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4", {
    variants: {
        variant: {
            // Relief : mêmes tokens `--relief-*` que le CTA de la landing, un cran plus bas puisque
            // ces boutons font la moitié de la hauteur. `solid` pour un remplissage plein, `subtle`
            // pour les remplissages clairs ou translucides, `destructive` pour la même géométrie
            // teintée de rouge. `ghost` et `link` restent plats : c'est ce qui les distingue.
            // Les variantes remplies peignent sous leur bordure transparente (le `border-box` par
            // défaut) : un `bg-clip-padding` y laisserait un anneau de 1px par lequel on voit le fond
            // de la page, en liseré blanc sous l'ombre portée. Il ne va donc qu'aux variantes non
            // remplies, jamais dans la base : sans `cn()` pour départager (un `<Link>` qui reçoit
            // `buttonVariants()`), deux `bg-clip-*` sur un même élément faisaient gagner `padding`.
            default: 'bg-primary text-primary-foreground shadow-[var(--relief-solid)] [a]:hover:bg-primary/80 hover:shadow-[var(--relief-solid-hover)]',
            outline: 'border-border bg-background bg-clip-padding shadow-[var(--relief-subtle)] hover:bg-muted hover:text-foreground hover:shadow-[var(--relief-subtle-hover)] aria-expanded:bg-muted aria-expanded:text-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50',
            secondary: 'bg-secondary text-secondary-foreground shadow-[var(--relief-subtle)] hover:bg-secondary/80 hover:shadow-[var(--relief-subtle-hover)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground',
            ghost: 'bg-clip-padding hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50',
            destructive: 'border-destructive/15 bg-destructive/10 text-destructive shadow-[var(--relief-destructive)] hover:border-destructive/25 hover:bg-destructive/20 hover:shadow-[var(--relief-destructive-hover)] focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:border-destructive/25 dark:bg-destructive/20 dark:hover:border-destructive/35 dark:hover:bg-destructive/30 dark:focus-visible:ring-destructive/40',
            link: 'bg-clip-padding text-primary underline-offset-4 hover:underline',
        },
        size: {
            default: 'h-8 gap-1.5 px-2.5 has-data-[icon=inline-end]:pe-2 has-data-[icon=inline-start]:ps-2',
            xs: "h-6 gap-1 rounded-[min(var(--radius-md),10px)] px-2 text-xs in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pe-1.5 has-data-[icon=inline-start]:ps-1.5 [&_svg:not([class*='size-'])]:size-3",
            sm: "h-7 gap-1 rounded-[min(var(--radius-md),12px)] px-2.5 text-[0.8rem] in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pe-1.5 has-data-[icon=inline-start]:ps-1.5 [&_svg:not([class*='size-'])]:size-3.5",
            lg: 'h-9 gap-1.5 px-2.5 has-data-[icon=inline-end]:pe-2 has-data-[icon=inline-start]:ps-2',
            icon: 'size-8',
            'icon-xs': "size-6 rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-3",
            'icon-sm': 'size-7 rounded-[min(var(--radius-md),12px)] in-data-[slot=button-group]:rounded-lg',
            'icon-lg': 'size-9',
        },
    },
    defaultVariants: {
        variant: 'default',
        size: 'default',
    },
})

export type ButtonVariantProps = VariantProps<typeof buttonVariants>
export type ButtonVariant = NonNullable<ButtonVariantProps['variant']>
