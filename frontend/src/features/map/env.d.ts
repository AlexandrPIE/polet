/** Переменные окружения сборки, которые читает карта (ARCHITECTURE §13.3). */
interface ImportMetaEnv {
  /** Ключ MapTiler. Кладёт владелец проекта в `frontend/.env.local`; без него — открытые источники. */
  readonly VITE_MAPTILER_KEY?: string
}
