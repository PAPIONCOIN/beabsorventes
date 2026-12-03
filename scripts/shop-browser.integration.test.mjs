import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const BASE = process.env.SHOP_URL || "http://127.0.0.1:8080";

async function shopUp() {
  try {
    const res = await fetch(BASE, { signal: AbortSignal.timeout(2500) });
    return res.ok;
  } catch {
    return false;
  }
}

describe("navegador: compra e frete", () => {
  /** @type {import('playwright').Browser | undefined} */
  let browser;
  /** @type {import('playwright').Page | undefined} */
  let page;
  /** @type {string[]} */
  const pageErrors = [];

  before(async () => {
    assert.ok(await shopUp(), `loja fora do ar em ${BASE}`);
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.SHOP_CHROMIUM_PATH,
    });
    page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on("pageerror", (error) => {
      pageErrors.push(error.message);
    });
  });

  after(async () => {
    await browser?.close();
  });

  it("não quebra o cliente com APIs de Node", async () => {
    assert.ok(page);
    await page.goto(`${BASE}/loja`, { waitUntil: "networkidle" });
    assert.equal(
      pageErrors.filter((msg) => /node:crypto|createHmac|externalized/i.test(msg)).length,
      0,
      pageErrors.join("\n"),
    );
    await page.getByText("SITE EM TESTE").waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
    assert.equal(await page.getByText("SITE EM TESTE").count(), 0);
  });

  it("adiciona peça na sacola e cota o CEP", async () => {
    assert.ok(page);
    await page.goto(`${BASE}/produto/ciclo-mini`, { waitUntil: "networkidle" });
    await page.getByLabel(/cep/i).first().fill("11700170");
    await page.getByText(/PAC|SEDEX/i).first().waitFor({ timeout: 15000 });
    await page.getByRole("button", { name: "Adicionar à sacola" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor({ timeout: 8000 });
    const bag = await dialog.innerText();
    assert.match(bag, /Ciclo Mini/i);
    assert.equal(
      pageErrors.filter((msg) => /node:crypto|createHmac|externalized/i.test(msg)).length,
      0,
      pageErrors.join("\n"),
    );
  });

  it("leva a sacola até o checkout", async () => {
    assert.ok(page);
    await page.goto(`${BASE}/loja`, { waitUntil: "domcontentloaded" });
    await page.evaluate(() => {
      localStorage.setItem(
        "bea-cart",
        JSON.stringify({
          state: {
            lines: [{ slug: "ciclo-mini", printId: "padrao", size: "Único", qty: 1 }],
          },
          version: 0,
        }),
      );
    });
    await page.goto(`${BASE}/checkout`, { waitUntil: "networkidle" });
    const body = await page.locator("body").innerText();
    assert.match(body, /Ciclo Mini|Finalizar pedido/i);
    assert.doesNotMatch(body, /sacola está vazia/i);
    assert.match(body, /PIX|Frete|CEP/i);
  });

  it("abre o contato com o e-mail da loja", async () => {
    assert.ok(page);
    await page.goto(`${BASE}/contato`, { waitUntil: "domcontentloaded" });
    const body = await page.locator("body").innerText();
    assert.match(body, /beabsorventes@gmail.com/);
    assert.match(body, /Fale conosco|Contato/i);
  });

  it("mostra o formulário de cadastro", async () => {
    assert.ok(page);
    await page.goto(`${BASE}/cadastro`, { waitUntil: "networkidle" });
    await page.getByText(/Seja cliente|Meu cadastro|Nome/i).first().waitFor({ timeout: 10000 });
    const body = await page.locator("body").innerText();
    assert.match(body, /Nome/);
    assert.match(body, /E-mail/);
    assert.match(body, /CPF/);
    assert.match(body, /Senha|WhatsApp|CEP/i);
  });

  it("recupera o acesso por link único e atualiza o catálogo durante a navegação", {
    skip: !process.env.SHOP_TEST_ADMIN_PASSWORD || new URL(BASE).hostname !== "127.0.0.1",
  }, async () => {
    assert.ok(browser);
    const admin = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const customer = await browser.newPage();
    const email = `recuperacao-${Date.now()}@example.test`;
    const password = "local-review-customer-94";
    try {
      await admin.goto(`${BASE}/admin`);
      await admin.locator("#email-admin").fill("review-admin@example.test");
      await admin.locator("#senha").fill(process.env.SHOP_TEST_ADMIN_PASSWORD);
      await admin.getByRole("button", { name: "Entrar" }).click();
      await admin.getByRole("heading", { name: "Pedidos e clientes" }).waitFor();
      await admin.getByPlaceholder("Nome", { exact: true }).fill("Cliente de revisão");
      await admin.getByPlaceholder("E-mail", { exact: true }).fill(email);
      await admin.getByRole("button", { name: "Salvar cliente" }).click();
      const row = admin.getByRole("row").filter({ hasText: email });
      await row.getByRole("button", { name: "Gerar link de acesso" }).click();
      const linkField = admin.locator("#customer-recovery-link");
      await linkField.waitFor();
      const link = new URL(await linkField.inputValue());
      const resetPage = `${BASE}${link.pathname}${link.search}`;

      await customer.goto(resetPage, { waitUntil: "networkidle" });
      await customer.locator("#nova-senha").fill(password);
      await customer.locator("#confirmar-senha").fill(password);
      await customer.getByRole("button", { name: "Salvar senha" }).click();
      await customer.getByText("Senha atualizada", { exact: false }).waitFor({ timeout: 10000 });

      await customer.goto(resetPage, { waitUntil: "networkidle" });
      await customer.locator("#nova-senha").fill(password);
      await customer.locator("#confirmar-senha").fill(password);
      await customer.getByRole("button", { name: "Salvar senha" }).click();
      await customer.getByText("Este link expirou ou já foi usado", { exact: false }).waitFor();

      await customer.goto(`${BASE}/conta`);
      await customer.locator("#login-email").fill(email);
      await customer.locator("#login-senha").fill(password);
      await customer.getByRole("button", { name: "Entrar" }).click();
      await customer.waitForURL("**/compras");

      await customer.goto(BASE, { waitUntil: "networkidle" });
      const key = Date.now();
      const slug = `amostra-revisao-${key}`;
      await admin.locator("#prod-name").fill("Amostra de revisão");
      await admin.locator("#prod-price").fill("79,90");
      await admin.locator("#prod-slug").fill(slug);
      await admin.locator("#prod-sku").fill(`REV${key}`);
      await admin.locator("#prod-desc").fill("Descrição de um produto criado para o teste local.");
      await admin.locator("#prod-details").fill("Detalhe do produto de revisão.");
      await admin.getByRole("button", { name: "Adicionar peça" }).click();
      await admin.getByText("Peça adicionada.", { exact: true }).waitFor();

      await customer.getByRole("link", { name: "Loja", exact: true }).first().click();
      await customer.locator(`a[href="/produto/${slug}"]`).first().click();
      await customer.getByRole("heading", { name: "Amostra de revisão" }).waitFor();
      assert.match(await customer.locator("main").innerText(), /79,90/);
    } finally {
      await admin.close();
      await customer.close();
    }
  });
});
