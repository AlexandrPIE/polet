/**
 * Легенда карты (DESIGN §4.2): точки, линия текущего транспорта, зоны без связи, подпись о рельефе.
 * Подпись «рельеф ×3» есть всегда в 3D; без высот — «рельеф недоступен»; в 2D — «вид сверху, рельеф плоский».
 * Компактная; заголовок «Обозначения» сворачивает её до одной строки, чтобы не закрывать карту.
 */
import { ChevronDown } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { GlassPanel, type Mode } from "@/shared/ui";
import { TERRAIN_EXAGGERATION } from "../config";
import { legendOverlayRef, useMapRuntime } from "../runtime";

function Row({ swatch, children }: { swatch: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-center gap-1.5">
      <span aria-hidden className="grid w-3 shrink-0 place-items-center">
        {swatch}
      </span>
      {children}
    </li>
  );
}

const dot = "block size-2 rounded-full";

export function MapLegend({
  mode,
  showRoute,
  showZones,
  extra,
}: {
  mode: Mode;
  showRoute: boolean;
  showZones: boolean;
  extra?: ReactNode;
}) {
  // По умолчанию свёрнута: карта свободнее, обозначения — по нажатию.
  const [open, setOpen] = useState(false);
  const { terrain, view3d } = useMapRuntime(
    useShallow((s) => ({ terrain: s.terrain, view3d: s.view3d })),
  );
  const relief =
    terrain === "failed"
      ? "рельеф недоступен"
      : view3d
        ? `рельеф ×${TERRAIN_EXAGGERATION}`
        : "вид сверху · рельеф плоский";
  return (
    // Обёртка измеряется картой: маршрут вписывается мимо легенды (camera.ts).
    <div ref={legendOverlayRef}>
      <GlassPanel
        as="section"
        aria-label="Легенда карты"
        density="regular"
        radius="card"
        className="px-2 py-1.5"
      >
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex w-full items-center justify-between gap-2 text-[10.5px] leading-[14px] font-medium text-ink-3 hover:text-ink-2"
        >
          Обозначения
          <ChevronDown
            aria-hidden
            className={`size-3 transition-transform ${open ? "" : "-rotate-90"}`}
          />
        </button>
        {open ? (
          <ul className="mt-1 grid gap-[3px] text-[11px] leading-[14px] font-[550] text-ink-2">
            <Row swatch={<i className={`${dot} bg-blue`} />}>База</Row>
            <Row
              swatch={
                <i
                  className={`${dot} bg-white shadow-[0_0_0_1.5px_var(--blue)]`}
                />
              }
            >
              Назначение
            </Row>
            <Row
              swatch={
                <i
                  className={`${dot} bg-(--map-pad-fill) shadow-[0_0_0_1.5px_var(--map-pad-ring)]`}
                />
              }
            >
              Площадка
            </Row>
            {showRoute ? (
              mode === "car" ? (
                <Row
                  swatch={
                    <i className="block h-[3px] w-3 rounded-full bg-mode-car shadow-[0_0_0_1px_var(--gray-900)]" />
                  }
                >
                  Дорога · OSM
                </Row>
              ) : (
                <Row
                  swatch={
                    <i
                      className="block h-[2px] w-3 rounded-full"
                      style={{
                        backgroundImage: `repeating-linear-gradient(90deg, var(${mode === "helicopter" ? "--mode-heli" : "--mode-drone"}) 0 5px, transparent 5px 8px)`,
                      }}
                    />
                  }
                >
                  Воздушная линия · модель
                </Row>
              )
            ) : null}
            {showZones ? (
              <Row
                swatch={
                  <i className="block size-2 border border-dashed border-(--map-zone-line) bg-(--map-zone-hatch)" />
                }
              >
                Зона без связи · модель
              </Row>
            ) : null}
            {extra}
            <li className="font-medium text-ink-3">{relief}</li>
          </ul>
        ) : null}
      </GlassPanel>
    </div>
  );
}
