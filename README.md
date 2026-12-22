<p>
  <img src="./docs/readme/hero.svg" width="100%" alt="NX5 Control Panel. La base de un equipo de LoL.">
</p>

**Panel privado para organizar un equipo de League of Legends.** Reúne las tareas, el calendario, los documentos y los avisos en un solo sitio, y todo el equipo ve los cambios en el momento.

`Node.js 24` `SQLite` `JavaScript sin framework` `Server-Sent Events` `Web Push` `Google Sign-In`

[Qué incluye](#qué-incluye) · [Cómo funciona](#cómo-funciona) · [Instalación](#instalación) · [Documentación](#documentación)

## Qué incluye

### Tablón de tareas

<p>
  <img src="./docs/readme/tareas.webp" width="100%" alt="Tablón de tareas con las columnas Pendiente, En curso y Hecha.">
</p>

Tareas con prioridad, etiquetas, responsables, fecha límite, subtareas, enlaces, comentarios e historial. Se mueven arrastrando, con un toque o solo con el teclado.

### Calendario

<p>
  <img src="./docs/readme/calendario.webp" width="100%" alt="Calendario mensual en tema claro, con los eventos del equipo.">
</p>

Scrims, partidos, reuniones y contenido por mes, por semana o en una agenda. Cada evento se puede pasar a Google Calendar.

### Directorio

<p>
  <img src="./docs/readme/directorio.webp" width="100%" alt="Directorio con documentos, contactos y redes del equipo.">
</p>

Documentos de Drive, contactos y redes con buscador, categorías propias y favoritos para cada miembro.

### En el móvil

<p>
  <img src="./docs/readme/movil.webp" width="100%" alt="Inicio, tareas y calendario en la pantalla de un móvil.">
</p>

Se instala en la pantalla de inicio y avisa de cambios y recordatorios, según lo que elija cada miembro.

<sub>Las capturas usan datos inventados.</sub>

## Cómo funciona

<p>
  <img src="./docs/readme/arquitectura.svg" width="100%" alt="El equipo entra con Google; un servidor Node.js guarda los datos en SQLite, reparte los cambios en directo y envía avisos al móvil.">
</p>

Cuando alguien mueve una tarea, el resto la ve moverse sin recargar:

```mermaid
sequenceDiagram
    actor Ana
    participant S as Servidor
    participant B as SQLite
    actor Leo
    Ana->>S: Mueve la tarea a «Hecha»
    S->>S: Comprueba sesión e invitación
    S->>B: Guarda el cambio y el historial
    S-->>Ana: Confirmado
    S-)Leo: Aviso en directo (SSE)
    Leo->>S: Pide el tablón actualizado
    S-->>Leo: Tareas al día
```

**Decisiones técnicas**

- **Dos dependencias.** `google-auth-library` y `web-push`. El servidor HTTP, la base de datos y los tests son los que trae Node.
- **Acceso solo por invitación.** El servidor verifica la cuenta de Google y comprueba que esté en la lista antes de mostrar nada.
- **Sesión en dos partes.** Una referencia en la pestaña y una cookie `HttpOnly`; ninguna sirve sin la otra.
- **Reconexión automática.** Si se corta la conexión, el panel reintenta y recupera lo que se haya perdido.
- **Accesible.** Se maneja con teclado, respeta la preferencia de movimiento reducido y tiene tema claro y oscuro.

## Instalación

Necesitas [Node.js 24](https://nodejs.org/) o superior y un cliente web de OAuth creado en [Google Auth Platform](https://console.cloud.google.com/auth/clients), con `http://localhost` y `http://localhost:3000` como orígenes autorizados.

1. Clona el proyecto e instala las dependencias:

   ```sh
   git clone https://github.com/rubenvg16/NX5ControlPanel.git
   cd NX5ControlPanel
   npm ci
   ```

2. Crea un archivo `.env` en la raíz:

   ```ini
   GOOGLE_CLIENT_ID=tu-id-de-cliente.apps.googleusercontent.com
   INVITED_EMAILS=persona1@gmail.com,persona2@gmail.com
   ```

3. Arranca el panel y abre `http://localhost:3000`:

   ```sh
   npm start
   ```

| Variable | Obligatoria | Para qué sirve |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` | Sí | Identifica tu cliente web de Google |
| `INVITED_EMAILS` | Sí | Cuentas que pueden entrar, separadas por comas |
| `PORT` | No | Puerto del servidor (3000 si no se indica) |
| `VAPID_SUBJECT` | No | Contacto para los avisos en el móvil; configúralo antes de publicar el panel |

El servidor solo escucha en tu equipo. Para compartirlo hace falta un despliegue con HTTPS y almacenamiento persistente.

## Tests

```sh
npm test
```

212 tests con identidades ficticias cubren tareas, calendario, sesiones, avisos e interfaz.

## Estructura

```text
src/             Servidor, API, sesiones, avisos y acceso a SQLite
public/          Interfaz en HTML, CSS y JavaScript
test/            Tests con el ejecutor de Node
docs/            Manual y referencia de la API
cloudflare-poc/  Prueba de concepto en Cloudflare Workers
```

## Documentación

- [Manual de uso](docs/manual.md) (en inglés)
- [API del calendario](docs/calendar-api.md)
- [API del directorio](docs/directory-api.md) (en inglés)
- [Prueba en Cloudflare Workers](cloudflare-poc/README.md)
- [Créditos de componentes](docs/uiverse-credits.md)

---

Hecho por [Rubén Villarrubia](https://github.com/rubenvg16). NX5 Control Panel no está avalado por Riot Games.
