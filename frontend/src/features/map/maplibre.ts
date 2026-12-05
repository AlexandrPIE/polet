/**
 * Подключение MapLibre GL JS 6.
 *
 * В версии 6 библиотека — ES-модуль, а воркер лежит отдельным файлом рядом с ним
 * (`maplibre-gl-worker.mjs`) и по умолчанию ищется относительно `import.meta.url` модуля.
 * После сборки Vite (и в dev-режиме с предварительной сборкой зависимостей) рядом его нет,
 * поэтому адрес воркера задаём явно: Vite копирует файл в сборку и отдаёт его адрес.
 */
import * as maplibregl from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import 'maplibre-gl/dist/maplibre-gl.css'

maplibregl.setWorkerUrl(workerUrl)

export { maplibregl, workerUrl }
