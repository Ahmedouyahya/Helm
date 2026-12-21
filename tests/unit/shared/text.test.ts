import { capText, formatBytes, hostMatches, isRiskyLabel, normalizeText, shortUrl } from "@helm/shared";
import { describe, expect, it } from "vitest";

describe("normalizeText", () => {
  it("collapses spaces, keeps paragraph breaks", () => {
    expect(normalizeText("  a \t b  \n\n\n\n c  ")).toBe("a b\n\nc");
  });
  it("handles CRLF and non-breaking spaces", () => {
    expect(normalizeText("a\r\nb\rc")).toBe("a\nb\nc");
    expect(normalizeText("a  b")).toBe("a b");
  });
});

describe("capText", () => {
  it("leaves short text alone and explains a cut", () => {
    expect(capText("abc", 5)).toBe("abc");
    const cut = capText("abcdefghij", 4);
    expect(cut.startsWith("abcd\n")).toBe(true);
    expect(cut).toContain("truncated 6 chars");
  });
});

describe("hostMatches", () => {
  it("matches hosts and wildcard suffixes", () => {
    expect(hostMatches("www.paypal.com", "paypal.com")).toBe(true);
    expect(hostMatches("notpaypal.com", "paypal.com")).toBe(false);
    expect(hostMatches("x.my.bank", "*.bank")).toBe(true);
    expect(hostMatches("bank", "*.bank")).toBe(true);
    expect(hostMatches("PayPal.com", " PAYPAL.COM ")).toBe(true);
    expect(hostMatches("example.com", "")).toBe(false);
  });
});

describe("isRiskyLabel", () => {
  it("flags money and destruction", () => {
    for (const l of ["Place order", "Place your order", "Delete", "Buy now", "Pay", "Checkout", "Transfer", "Subscribe"])
      expect(isRiskyLabel(l), l).toBe(true);
  });
  it("knows the words of the panel's other languages and a few more", () => {
    for (const l of ["Payer 12 €", "Passer la commande", "Supprimer le compte", "S’abonner", "Pagar", "Realizar pedido", "Excluir conta"])
      expect(isRiskyLabel(l), l).toBe(true);
    for (const l of ["Jetzt kaufen", "Überweisen", "Löschen", "Acquista ora", "Elimina", "ادفع الآن", "حذف الحساب", "تأكيد الدفع", "شراء"])
      expect(isRiskyLabel(l), l).toBe(true);
    for (const l of ["Pays", "Payeur", "Rechercher", "Compras", "Zahlen", "Annuler", "Volver", "بحث", "حول", "إلغاء"])
      expect(isRiskyLabel(l), l).toBe(false);
  });
  it("does not flag ordinary uses of the same words", () => {
    for (const l of ["Search", "Payment history", "Order history", "Sort order", "Orders"]) expect(isRiskyLabel(l), l).toBe(false);
  });
});

describe("shortUrl", () => {
  it("shortens urls", () => {
    expect(shortUrl("https://example.com/")).toBe("example.com");
    expect(shortUrl("https://example.com/a?b=1")).toBe("example.com/a?b=1");
    expect(shortUrl(`https://e.com/${"x".repeat(100)}`, 20)).toHaveLength(20);
    expect(shortUrl("not a url")).toBe("not a url");
  });
});

describe("formatBytes", () => {
  it("picks a unit", () => {
    expect(formatBytes(10)).toBe("10 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(3 * 1024 * 1024)).toBe("3.0 MB");
  });
});
