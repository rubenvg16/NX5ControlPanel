# Private directory API

Use `GET /api/directory` to load the shared directory and the signed-in member's favorites. Refresh it after mutations and on `resources` events from `/api/events`. Favorite changes never broadcast. All routes require the same Google invitation as `/api/tasks`; uninvited requests return `401`.

## Read the directory

Example `200` response:

```json
{
  "resources": [{ "id": 7, "name": "Schedule", "category": "Training", "description": "Weekly", "url": "https://example.org/", "archived": false }],
  "categories": ["Training"],
  "favorites": [7]
}
```

`resources` includes archived entries in ID order. `categories` lists only custom names; also offer `drive`, `contact` and `social`. `favorites` contains only the caller's resource IDs. Hide archived resources from active and favorite views, even when their IDs remain in `favorites`. Restoring a resource makes it visible again without changing anyone's choices.

Legacy `GET /api/resources` returns `200 { resources }` with active entries only and no `archived` field.

## Change the directory

Send `application/json`. Only the favorite route is personal; all other changes are shared.

| Method and path | Request | Result |
| --- | --- | --- |
| `POST /api/directory/categories` | `{ "name": "Training" }` | `201 { category }` |
| `POST /api/resources` | Resource fields below | `201 { resource }` |
| `PUT /api/resources/:id` | Resource fields below | `200 { resource }` |
| `PUT /api/resources/:id/favorite` | `{ "favorite": true }` or `false` as the field value | `200 { favorite }` |
| `PUT /api/resources/:id/archive` | `{ "archived": true }` or `false` to restore | `200 { archived }` |

Category names are trimmed, Unicode-normalized and limited to 1–100 characters. Duplicates, including built-ins, are rejected ignoring case. Use the returned spelling when assigning a category.

For resource creation and editing send `name` (1–100 characters), `description` (1–500), `category` (built-in or existing custom name) and `url` (HTTPS only, without embedded credentials; optional for `contact`). Store links to resource or management pages, not passwords, tokens, or links that grant access by themselves. Editing does not change archive status.

Invalid values or extra fields return `400`; missing resource IDs on updates return `404`.
