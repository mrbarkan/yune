# Yune

Comida, movimento, água e sono — o seu dia num só mostrador.

Yune é um web app instalável (PWA) para iPhone e Android. Cada dia aparece como um relógio de 24 horas:
o arco violeta é o sono, os traços azuis são o movimento, os pontos vermelhos são as refeições
(o tamanho acompanha as calorias) e os riscos ciano são os copos d'água. No centro, quantas calorias faltam
para a meta do dia.

**Registrar**

- **Comida** — feita para digitar o mínimo:
  - busca instantânea no aparelho: ~500 alimentos da **Tabela TACO**, itens do dia a dia que ela não traz e suplementos
    populares, com medidas caseiras (concha, colher de servir, unidade);
  - atalhos de **Repetir** refeições e itens **Frequentes**; digitar só um número lança as calorias direto;
  - **foto do prato**, **foto do rótulo** ou texto livre → a IA estima ou transcreve, e a pessoa confere;
  - **receitas**: "Fiz mais do que comi" salva o preparo e registra só a porção comida.
- **Movimento** — atividade, duração e intensidade; o gasto é estimado por METs e pelo peso (ou digite o número do relógio).
- **Água** — os seus recipientes, com um toque (e meia dose). Bebidas registradas em Comida também contam como líquido.
- **Sono** — "Vou dormir agora" / "Acordei", ou os horários depois.
- **Beliscou algo?** e **Fechar o dia** — o que ficou sem registro, resolvido em poucos toques.

**Acompanhar**

- **Semana** — sete mostradores lado a lado, calorias por dia e médias.
- **Perfil** — peso e medidas, fotos de evolução (privadas) e questionário de saúde.
- **Pro** — dieta do nutricionista (avisos e opções por refeição), exames de sangue com gráficos e bioimpedância.
  No beta está liberado para todos.
- **Notificações** — água, lanche, hora de dormir e resumo do dia; sem números na tela bloqueada, a não ser que a pessoa ligue.

**Os dados são da pessoa** — exportar em planilha ou PDF, baixar tudo num .zip, desligar a IA e apagar a conta, em Ajustes.

Sem internet o app abre e avisa o que não conseguiu carregar; registrar exige conexão.

## Notificações no iPhone e no Android

| | Android (Chrome) | iPhone (iOS 16.4+) |
|---|---|---|
| Push | Funciona no navegador ou instalado | **Só com o app na Tela de Início** |
| Como instalar | Menu ⋮ → *Instalar app* | Safari → Compartilhar → *Adicionar à Tela de Início* |

Depois de instalado, abra o Yune pelo ícone → Ajustes → *Receber notificações neste aparelho*.
Os lembretes são enviados pelo servidor (Web Push), então chegam mesmo com o app fechado.

## Stack

- React + TypeScript + Vite, CSS próprio (sem framework de UI)
- Firebase: Authentication (e-mail e senha com confirmação, Google e, opcional, Apple), Firestore com regras de segurança em
  todas as coleções, Storage, Cloud Functions (2ª geração) e Cloud Scheduler
- Claude (Anthropic), sempre com autorização prévia da pessoa e limite diário por pessoa:

  | Função | Uso | Modelo | Limite por dia |
  |---|---|---|---|
  | `estimateFood` | texto livre, foto do prato, rótulo | Haiku | 80 |
  | `readHealthDoc` | exames e bioimpedância | Haiku | 20 |
  | `importDietPlan` | dieta do nutricionista | Sonnet | 10 |

- Stripe (cartão, em reais) para o Pro
- Dados: Tabela TACO 4ª ed. (NEPA/Unicamp) via [taco-api](https://github.com/raulfdm/taco-api) (MIT);
  suplementos a partir das tabelas nutricionais publicadas pelos fabricantes e varejistas — confira o rótulo do seu.
- Web Push com chaves VAPID (`sendReminders`)

## Rodar no computador

Precisa de Node 22 e Java (emuladores). Nada aqui toca o projeto de verdade.

```bash
npm install && npm --prefix functions install
echo "APP_URL=http://localhost:8080" > functions/.env.local

npm run emulators      # terminal 1: Auth, Firestore, Storage e Functions locais
npm run seed:emu       # terminal 2: uma paciente de teste com 8 semanas de dados
npm run dev:emu        # o app em http://localhost:8080
```

O login de teste é `paciente@yune.test`; a senha está no topo de `functions/scripts/seed.ts`.

- `npm run check` — tipos e todos os testes unitários
- `npm run test:rules` — regras do Firestore e do Storage (sobe os próprios emuladores; feche os outros antes)

## Como colocar no ar

### 1. Firebase

Crie um projeto em [console.firebase.google.com](https://console.firebase.google.com) no plano **Blaze**
(Cloud Functions e o agendador exigem faturamento; poucas dezenas de pessoas cabem na cota gratuita, mas cada uma com
notificações ligadas gera leituras no Firestore a cada 5 minutos). Crie também um alerta de orçamento. No console:

- *Authentication → Método de login*: ative **E-mail/senha** e **Google** (o botão do Google aparece sempre).
  Em *Configurações → Domínios autorizados*, adicione o domínio do app.
- *Firestore Database*: crie o banco (região `southamerica-east1`, modo de produção).
- *Storage*: ative o bucket padrão.
- *Configurações do projeto → Seus apps*: crie um app da Web e copie a configuração para o `.env.local`.

O login com Google usa redirecionamento, então `VITE_FIREBASE_AUTH_DOMAIN` precisa ser **o domínio em que o app está
publicado**. Num domínio próprio, adicione `https://<domínio>/__/auth/handler` aos URIs de redirecionamento do cliente OAuth,
no console do Google Cloud. Entrar com Apple: crie o Services ID e a chave na Apple, ative o provedor no Firebase e defina
`VITE_APPLE_SIGNIN=1`.

Nesta pasta:

```bash
npm install && npm --prefix functions install
npm install -g firebase-tools
firebase login
firebase use --add                      # escolha o projeto
firebase deploy --only firestore,storage
```

Faça esse primeiro deploy num terminal interativo: as regras do Storage consultam o Firestore, e o CLI pede para conceder o
papel que permite isso. Sem ele, todo envio de arquivo é recusado.

Depois libere o domínio do app para ler os arquivos privados (fotos, laudos). Edite `storage.cors.json` com o seu domínio e rode:

```bash
gcloud storage buckets update gs://<bucket> --cors-file=storage.cors.json
```

### 2. Stripe

Mesmo com o Pro liberado no beta, os segredos da Stripe precisam existir para o deploy das functions. Comece no modo de teste.

- Crie um produto com dois preços em BRL, com as *lookup keys* `yune_pro_monthly` e `yune_pro_annual`.
- Ative o portal do cliente, com cancelamento.
- Em *Checkout*, limite cada cliente a uma assinatura; em *Assinaturas*, cancele se todas as novas tentativas de cobrança falharem.
- Depois do deploy das functions, crie um webhook para a URL de `stripeWebhook` com os eventos
  `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid` e `invoice.payment_failed`.
  Grave o segredo dele em `STRIPE_WEBHOOK_SECRET` (antes disso, use um valor provisório) e publique as functions de novo.

### 3. Chaves, segredos e functions

```bash
npx web-push generate-vapid-keys          # gera a chave pública e a privada

firebase functions:secrets:set ANTHROPIC_API_KEY
firebase functions:secrets:set VAPID_PUBLIC_KEY
firebase functions:secrets:set VAPID_PRIVATE_KEY
firebase functions:secrets:set VAPID_SUBJECT          # ex.: mailto:voce@email.com
firebase functions:secrets:set STRIPE_SECRET_KEY
firebase functions:secrets:set STRIPE_WEBHOOK_SECRET

echo "APP_URL=https://SEU-DOMINIO" > functions/.env.SEU-PROJETO   # sem barra no fim

firebase deploy --only functions
```

`sendReminders` roda sozinha a cada 5 minutos (o deploy cria o job no Cloud Scheduler).
Defina também um limite de gastos no [console da Anthropic](https://console.anthropic.com).

### 4. App

```bash
cp .env.example .env.local   # preencha com a configuração do app da Web e a chave pública VAPID
npm run build
firebase deploy --only hosting
```

### 5. Antes de abrir ao público

- **Política de privacidade e termos de uso ainda não existem no app.** Ele guarda dados de saúde (dados sensíveis na LGPD):
  publique os textos, revisados por quem entende, e coloque os links no cadastro, em Sobre e na autorização da IA.
- Para começar a cobrar: rode o `grant-beta` (dá o prazo final a quem usou o beta) e, no mesmo release, ponha
  `PRO_OPEN = false` em `src/lib/pro.ts` e `functions/src/pro.ts`. Detalhes em `CLAUDE.md`.

## Segurança

- Regras do Firestore e do Storage: cada pessoa só lê e altera os próprios registros e arquivos, e só depois de confirmar o e-mail.
  As regras também validam tipos e limites de cada campo.
- Exames, bioimpedância, dieta, cobrança e direito ao Pro: só o servidor grava.
- As chaves da Anthropic e da Stripe e a chave privada VAPID ficam só no Secret Manager, nunca no frontend.
- As functions chamadas pelo app exigem login com e-mail confirmado. `stripeWebhook` é pública e confere a assinatura da Stripe;
  `sendReminders` só o agendador chama.
- Apagar a conta cancela a assinatura e remove registros, arquivos e login.

As estimativas de calorias são aproximadas e não substituem orientação profissional.
