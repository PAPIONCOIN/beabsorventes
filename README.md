# Beabsorventes

Loja de absorventes reutilizáveis de tecido, voltada ao público feminino.

## Prévia de compartilhamento

O título do cartão vem de `src/lib/og/site.json`. A imagem publicada é `public/og.jpg`, um JPEG de 1200 × 630 pixels com até 600 KiB.

Prepare a imagem e o JSON na pasta local `.grok`, fora de `public`. Use estes comandos para publicar os arquivos completos e verificar o cartão.

```sh
node scripts/write-atomic.mjs .grok/og.jpg.tmp public/og.jpg
node scripts/write-atomic.mjs .grok/site.json.tmp src/lib/og/site.json
node scripts/brand-check.mjs
```

Em execuções em segundo plano, `.grok/og-pending` sinaliza que o cartão está em preparação e silencia os avisos da prévia por até 10 minutos. Remova o marcador ao terminar. A checagem direta avalia os arquivos a qualquer momento.

## Testes

```sh
npm ci
npx playwright install chromium
npm test
```

A suíte inicia uma instância local da loja com banco em memória. A variável `SHOP_CHROMIUM_PATH` permite usar um Chromium já instalado.
