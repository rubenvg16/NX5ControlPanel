# Prueba de concepto en Cloudflare Workers

Esta carpeta comprueba, en el plan gratuito de Cloudflare Workers, las dos piezas de las que depende la migración completa:

1. **Google Sign-In** verificado dentro de un Worker con WebCrypto (`src/google-jwks.mjs`, compartido con la app principal), con las mismas reglas de invitación que el panel (`src/google-auth.mjs`).
2. **D1** (SQLite gestionado): cada visita con sesión iniciada se guarda y se cuenta.

No toca el panel, sus datos ni `npm start`. Se despliega como un Worker aparte llamado `lol-team-panel-poc`.

## Ejecutar los tests

Desde la raíz del repositorio:

```sh
node --test test/google-jwks.test.mjs cloudflare-poc/test/worker.test.mjs
```

## Desplegarla (unos 10 minutos)

Ejecuta estos comandos desde esta carpeta (`cloudflare-poc/`), con Node 24.

1. Instala las dependencias: `npm install`.
2. Inicia sesión en una cuenta gratuita de Cloudflare: `npx wrangler login` (abre el navegador).
3. Crea la base de datos: `npx wrangler d1 create lol-team-panel-poc`. Copia el `database_id` que aparece en `wrangler.jsonc`.
4. En `wrangler.jsonc`, sustituye `REPLACE_WITH_GOOGLE_CLIENT_ID` por el ID del cliente web de OAuth que tienes en tu `.env` local (es público: se envía a todos los navegadores).
5. Guarda las invitaciones como secreto, no en el archivo: `npx wrangler secret put INVITED_EMAILS` y pega las direcciones separadas por comas.
6. Despliega: `npm run deploy`. Wrangler muestra la URL, por ejemplo `https://lol-team-panel-poc.<cuenta>.workers.dev`.
7. En [Google Auth Platform](https://console.cloud.google.com/auth/clients), abre el mismo cliente web y añade esa URL exacta (sin barra final) en **Orígenes autorizados de JavaScript**. Los cambios pueden tardar unos minutos.
8. Abre la URL y entra con una cuenta invitada. Resultado esperado: «Hola <nombre>. Visitas guardadas en D1: 1», que aumenta con cada inicio de sesión. Una cuenta no invitada ve «Not invited or session invalid».

Para probarla antes en local: crea `.dev.vars` con `GOOGLE_CLIENT_ID=...` e `INVITED_EMAILS=...`, añade `http://localhost:8787` a los orígenes de Google y ejecuta `npm run dev`.

## Eliminarla

`npx wrangler delete` y `npx wrangler d1 delete lol-team-panel-poc`. Después, quita el origen del cliente de Google.
