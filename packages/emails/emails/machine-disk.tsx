import * as React from "react";
import type { Brand } from "@rerun/contracts";
import { AlertMessage } from "../components/AlertMessage";
import { emailTranslator, type EmailLocale } from "../i18n";

export interface MachineDiskProps {
  /** `nearlyFull` past 95 %, `filling` past 80 %. */
  level: "filling" | "nearlyFull";
  /** Preformatted for the reader: "84 %", "17", "20". */
  percent: string;
  usedGb: string;
  totalGb: string;
  /** Set when the reader can buy storage: the price of a pack, preformatted, and where to buy it. */
  storage?: { gb: number; price: string; url: string };
  appUrl: string;
  unsubscribeUrl?: string;
  locale?: EmailLocale;
  brand?: Brand;
}

export default function MachineDisk({ level, percent, usedGb, totalGb, storage, appUrl, unsubscribeUrl, locale, brand }: MachineDiskProps) {
  const t = emailTranslator(locale, brand?.name);
  const values = { used: usedGb, total: totalGb };
  const body =
    level === "nearlyFull"
      ? storage
        ? t("machineDisk.nearlyFull.canAdd", { ...values, gb: storage.gb, price: storage.price })
        : t("machineDisk.nearlyFull.cannotAdd", values)
      : storage
        ? t("machineDisk.filling.canAdd", { ...values, gb: storage.gb, price: storage.price })
        : t("machineDisk.filling.cannotAdd", values);
  return (
    <AlertMessage
      hero={{ variant: "info" }}
      heading={level === "nearlyFull" ? t("machineDisk.nearlyFull.heading") : t("machineDisk.filling.heading", { percent })}
      body={body}
      action={storage ? { label: t("machineDisk.addStorage"), href: storage.url } : { label: t("common.openRerun"), href: appUrl }}
      appUrl={appUrl}
      unsubscribeUrl={unsubscribeUrl}
      locale={locale}
      brand={brand}
    />
  );
}

MachineDisk.PreviewProps = {
  level: "filling",
  percent: "84%",
  usedGb: "17",
  totalGb: "20",
  storage: { gb: 50, price: "$10", url: "https://app.rerun.build/?billing=storage" },
  appUrl: "https://app.rerun.build",
} satisfies MachineDiskProps;
