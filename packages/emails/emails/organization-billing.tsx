import * as React from "react";
import type { Brand } from "@rerun/contracts";
import { AlertMessage } from "../components/AlertMessage";
import type { HeroScene } from "../assets";
import { emailTranslator, type EmailLocale } from "../i18n";

export type OrganizationBillingKind = "welcome" | "paymentFailed" | "suspended" | "deletion";

export interface OrganizationBillingProps {
  kind: OrganizationBillingKind;
  organizationName: string;
  /** How many client workspaces it pays for, for the welcome. */
  workspaces?: number;
  /** "$150.00", preformatted, for a declined payment. */
  amountLabel?: string;
  /** "28 February 2027", preformatted: when everything is deleted, for a suspension and its notice. */
  deletionLabel?: string;
  /** The console, or Stripe's page of the open invoice for a declined payment. */
  actionUrl: string;
  appUrl: string;
  locale?: EmailLocale;
  brand?: Brand;
}

const SCENES: Record<OrganizationBillingKind, HeroScene> = {
  welcome: "trial-started",
  paymentFailed: "trial-ended",
  suspended: "subscription-ending",
  deletion: "trial-ended",
};

/** To the owners of an organization (an agency reselling Rerun), about what it pays Rerun. */
export default function OrganizationBilling({ kind, organizationName, workspaces = 0, amountLabel, deletionLabel = "", actionUrl, appUrl, locale, brand }: OrganizationBillingProps) {
  const t = emailTranslator(locale, brand?.name);
  const body = {
    welcome: () => t("organizationBilling.welcome.body", { organization: organizationName, count: workspaces }),
    paymentFailed: () => (amountLabel ? t("organizationBilling.paymentFailed.bodyWithAmount", { organization: organizationName, amount: amountLabel }) : t("organizationBilling.paymentFailed.body", { organization: organizationName })),
    suspended: () => t("organizationBilling.suspended.body", { organization: organizationName, date: deletionLabel }),
    deletion: () => t("organizationBilling.deletion.body", { organization: organizationName, date: deletionLabel }),
  }[kind]();
  return (
    <AlertMessage
      hero={{ scene: SCENES[kind] }}
      heading={t(`organizationBilling.${kind}.heading`, { organization: organizationName, date: deletionLabel })}
      body={body}
      action={{ label: t(`organizationBilling.${kind}.button`), href: actionUrl }}
      appUrl={appUrl}
      locale={locale}
      brand={brand}
    />
  );
}

export function organizationBillingSubject(kind: OrganizationBillingKind, organizationName: string, locale?: EmailLocale, deletionLabel = ""): string {
  const key = `organizationBilling${kind[0]!.toUpperCase()}${kind.slice(1)}` as `organizationBilling${Capitalize<OrganizationBillingKind>}`;
  return emailTranslator(locale)(`subjects.${key}`, { organization: organizationName, date: deletionLabel });
}

OrganizationBilling.PreviewProps = {
  kind: "welcome",
  organizationName: "Nordlys",
  workspaces: 10,
  actionUrl: "https://app.rerun.build/organization",
  appUrl: "https://app.rerun.build",
} satisfies OrganizationBillingProps;
