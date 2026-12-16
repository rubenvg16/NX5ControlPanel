# API del calendario compartido

Cualquier miembro autenticado puede consultar y modificar el calendario. Cada fecha tiene su propio `id` numérico: editarla o borrarla no afecta a las demás.

| Petición | Resultado |
| --- | --- |
| `GET /api/calendar` | 200 `{events}` con todas las fechas por `start`, luego `id` |
| `POST /api/calendar` | 201 `{events}` en el orden enviado; se guardan todas o ninguna |
| `PUT /api/calendar/:id` | 200 `{event}` con la fecha reemplazada |
| `DELETE /api/calendar/:id` | 200 `{deleted:true}` |

## Crear una o varias fechas

Envía `Content-Type: application/json`. El editor convierte las horas locales a UTC y envía un solo intervalo en `occurrences`. La API también admite lotes de eventos independientes. Ejemplo de un evento a las 19:00 en Madrid:

```json
{
  "title": "Preparar la jornada",
  "type": "Reuniones",
  "participants": [],
  "occurrences": [
    {"start": "2030-03-30T18:00:00.000Z", "end": "2030-03-30T19:00:00.000Z"}
  ]
}
```

- `title`: entre 1 y 120 caracteres tras quitar espacios exteriores.
- `type`: `Entrenamientos y scrims`, `Partidos y torneos`, `Reuniones`, `Contenido y redes` u `Otros eventos`.
- `participants`: correos únicos de `GET /api/members`. No se envían invitaciones ni se pide confirmación.
- `occurrences`: entre 1 y 260 intervalos UTC con milisegundos y `end` posterior a `start`. Límite del POST: 64 KiB.

Para `PUT` sustituye `occurrences` por `start` y `end` en el nivel principal (16 KiB). Cada evento devuelto tiene esos cinco campos y su `id`.

## Errores y actualización en directo

Datos inválidos: 400 `Invalid calendar event`. Fecha inexistente: 404 `Event not found`. Sin sesión: 401 `Sign-in required`. Cuerpo demasiado grande: 413 `Request body too large`.

El panel filtra los resultados de `GET` en el navegador, sin parámetros adicionales. El rango compara el día local de inicio, incluidos ambos extremos.

Al recibir `change` en `/api/events` con `scope: "calendar"` y `action: "calendar_changed"`, vuelve a consultar el calendario. Se emite una señal por cambio, sin título ni lista de participantes.
