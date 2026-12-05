/**
 * /dev/ui — витрина дизайн-системы (только в dev-сборке, см. app/router.tsx).
 * Все компоненты shared/ui во всех состояниях на фоне-заглушке карты, чтобы было видно стекло.
 * Наведение и фокус показаны принудительно (data-force-hover / data-force-focus, styles/global.css).
 */
import { Crosshair, Layers, Minus, Plus, RotateCcw } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { MapStub } from '@/features/map/MapStage'
import { VehicleModel } from '@/features/map/vehicles'
import { cn } from '@/shared/lib/cn'
import {
  formatCoords,
  formatDistance,
  formatDuration,
  formatMass,
  formatRub,
  formatRubPerMin,
  NO_DATA,
} from '@/shared/lib/format'
import {
  Banner,
  BottomSheet,
  MODE_NAME,
  Button,
  Card,
  Checkbox,
  Chip,
  ClockTime,
  DataTable,
  EmptyState,
  Field,
  GlassPanel,
  IconButton,
  ModeIcon,
  NumberField,
  PanelBody,
  PanelFooter,
  PanelHeader,
  PriorityChip,
  ProvenanceTag,
  RequestStateChip,
  SectionTitle,
  SegmentedControl,
  Select,
  Separator,
  SideSheet,
  SimulationTag,
  Skeleton,
  SkeletonText,
  Stat,
  StatusChip,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  TextButton,
  TextField,
  Tooltip,
  TriState,
  toast,
  type ButtonVariant,
  type Tri,
} from '@/shared/ui'

type ForcedState = 'normal' | 'hover' | 'focus' | 'disabled' | 'error' | 'loading'

const STATE_LABEL: Record<ForcedState, string> = {
  normal: 'обычное',
  hover: 'наведение',
  focus: 'фокус',
  disabled: 'отключено',
  error: 'ошибка',
  loading: 'загрузка',
}

/** Обёртка, принудительно включающая наведение или фокус у содержимого. */
function Forced({ state, children, className }: { state: ForcedState; children: ReactNode; className?: string }) {
  return (
    <div
      data-force-hover={state === 'hover' ? '' : undefined}
      data-force-focus={state === 'focus' ? '' : undefined}
      className={cn('grid gap-1', className)}
    >
      <span className="type-hint">{STATE_LABEL[state]}</span>
      {children}
    </div>
  )
}

function Section({ title, children, density = 'regular', className }: { title: string; children: ReactNode; density?: 'thin' | 'regular' | 'strong'; className?: string }) {
  return (
    <GlassPanel as="section" density={density} aria-label={title} className={cn('grid content-start gap-4 p-5', className)}>
      <h2 className="type-panel-title">{title}</h2>
      {children}
    </GlassPanel>
  )
}

const VARIANTS: ButtonVariant[] = ['primary', 'secondary', 'ghost', 'danger']
const BUTTON_STATES: ForcedState[] = ['normal', 'hover', 'focus', 'disabled', 'loading']
const FIELD_STATES: ForcedState[] = ['normal', 'hover', 'focus', 'error', 'disabled']
const TOGGLE_STATES: ForcedState[] = ['normal', 'hover', 'focus', 'error', 'disabled']

const DRONES = [
  { value: 'drone-30', label: 'БПЛА до 30 кг', description: 'грузоподъёмность 30 кг · дальность 40 км' },
  { value: 'drone-50', label: 'БПЛА до 50 кг', description: 'грузоподъёмность 50 кг · дальность 30 км' },
  { value: 'drone-off', label: 'Недоступный пункт', disabled: true },
]

interface Row {
  metric: string
  drone: string | null
  car: string | null
  heli: string | null
}
const ROWS: Row[] = [
  { metric: 'До площадки', drone: formatDuration(1680), car: formatDuration(2640), heli: formatDuration(3540) },
  { metric: 'Перевозка', drone: formatRub(8115), car: formatRub(5187), heli: formatRub(187583) },
  { metric: 'Итого с простоем', drone: formatRub(288115), car: null, heli: formatRub(777583) },
  { metric: 'Расстояние', drone: formatDistance(11203.9), car: formatDistance(14100), heli: formatDistance(11203.9) },
]

export function DevUiPage() {
  const [tone, setTone] = useState<'dark' | 'light'>('dark')
  const [opaque, setOpaque] = useState(false)
  const [sw, setSw] = useState(true)
  const [chk, setChk] = useState(true)
  const [seg, setSeg] = useState<string>('favorable')
  const [tri, setTri] = useState<Tri | null>('no')
  const [drone, setDrone] = useState<string | undefined>('drone-30')
  const [sheetOpen, setSheetOpen] = useState(true)
  const [sideOpen, setSideOpen] = useState(false)
  const [mode, setMode] = useState<'drone' | 'car' | 'helicopter'>('drone')

  return (
    <div className="relative h-full overflow-hidden" data-force-opaque={opaque ? '' : undefined}>
      <div className="fixed inset-0">
        <MapStub tone={tone} />
      </div>
      <div className="relative h-full overflow-y-auto">
        <div className="mx-auto grid max-w-[1320px] gap-4 p-4 pb-16">
          {/* Управление витриной */}
          <GlassPanel as="header" radius="bar" className="sticky top-0 z-30 flex flex-wrap items-center gap-4 px-4 py-2.5">
            <span className="type-brand">Тайга</span>
            <span className="type-section">Витрина дизайн-системы · /dev/ui</span>
            <div className="ml-auto flex flex-wrap items-center gap-4">
              <SegmentedControl
                aria-label="Фон"
                className="w-56"
                value={tone}
                onValueChange={setTone}
                options={[
                  { value: 'dark', label: 'Тёмная карта' },
                  { value: 'light', label: 'Светлая' },
                ]}
              />
              <Switch label="Непрозрачный запасной вид" checked={opaque} onCheckedChange={setOpaque} />
              <Link to="/" className="rounded-field px-2 py-1 text-[13px] font-semibold text-blue focus-ring hover:underline">
                К приложению
              </Link>
            </div>
          </GlassPanel>

          {/* Стекло */}
          <div className="grid grid-cols-4 gap-4">
            {(['thin', 'regular', 'strong'] as const).map((d) => (
              <GlassPanel key={d} density={d} interactive className="grid gap-1 p-4">
                <span className="type-label">GlassPanel · {d}</span>
                <span className="type-section">
                  {d === 'thin' ? 'Капсулы на карте' : d === 'regular' ? 'Панели с текстом' : 'Таблицы, листы, списки'}
                </span>
                <span className={cn(d === 'thin' ? 'text-[14px] font-semibold' : 'type-secondary text-ink-2')}>
                  {d === 'thin' ? 'Текст от 14 px, полужирный' : 'Вторичный текст 13 px читается на стекле'}
                </span>
              </GlassPanel>
            ))}
            <div className="grid content-start gap-2 p-1">
              <span className="glass-dark w-fit px-2 py-0.5 text-[11px] leading-4 font-semibold">Северная</span>
              <span className="w-fit rounded-pill border border-sim-tag-line bg-sim-tag-bg px-2.5 py-1 text-[11px] leading-[15px] font-semibold text-sim-tag-ink">
                Симуляция · точки условные
              </span>
              <span className="text-[10px] leading-[14px] font-medium text-map-attribution">
                © OpenStreetMap contributors · высоты: Terrain Tiles
              </span>
            </div>
          </div>

          <Section title="Модели транспорта в симуляции" density="strong">
            <div className="flex flex-wrap items-end gap-10 bg-map-land p-6">
              {(['drone', 'car', 'helicopter'] as const).map((m) => (
                <div key={m} className="grid justify-items-center gap-2 type-hint">
                  <VehicleModel mode={m} size={140} />
                  {MODE_NAME[m]}
                </div>
              ))}
              {(['drone', 'car', 'helicopter'] as const).map((m) => (
                <div key={`${m}-s`} className="grid justify-items-center gap-2 type-hint">
                  <VehicleModel mode={m} size={56} />
                  <VehicleModel mode={m} size={56} state="stale" />
                  56 px · связь потеряна
                </div>
              ))}
            </div>
          </Section>

          <div className="grid grid-cols-[2fr_1fr] gap-4">
            <Section title="Кнопки">
              <div className="grid grid-cols-[90px_repeat(5,1fr)] items-end gap-3">
                <span />
                {BUTTON_STATES.map((s) => (
                  <span key={s} className="type-hint">
                    {STATE_LABEL[s]}
                  </span>
                ))}
                {VARIANTS.map((v) => (
                  <Row4 key={v} label={v}>
                    {BUTTON_STATES.map((s) => (
                      <div key={s} data-force-hover={s === 'hover' ? '' : undefined} data-force-focus={s === 'focus' ? '' : undefined}>
                        <Button variant={v} disabled={s === 'disabled'} loading={s === 'loading'}>
                          {v === 'danger' ? 'Удалить' : v === 'primary' ? 'Рассчитать' : 'Сохранить'}
                        </Button>
                      </div>
                    ))}
                  </Row4>
                ))}
              </div>
              <Separator />
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="primary" size="l">
                  Рассчитать стоимость и доставку
                </Button>
                <Button variant="secondary" size="l">
                  Размер l
                </Button>
                <TextButton>Сохранить черновик</TextButton>
                <TextButton disabled>Отключено</TextButton>
                <IconButton label="Повторить">
                  <RotateCcw aria-hidden className="size-4" />
                </IconButton>
                <IconButton label="Слои" variant="secondary">
                  <Layers aria-hidden className="size-4" />
                </IconButton>
                <IconButton label="Режим 3D" pressed>
                  <span className="text-[12px] font-semibold">3D</span>
                </IconButton>
                <IconButton label="Отключено" disabled>
                  <Crosshair aria-hidden className="size-4" />
                </IconButton>
              </div>
            </Section>

            <Section title="Капсула управления (thin)" density="regular">
              <div className="flex items-start gap-6">
                <GlassPanel density="thin" radius="card" className="grid w-10 overflow-hidden">
                  {[
                    <span key="3d" className="text-[12px] font-semibold">3D</span>,
                    <Crosshair key="c" aria-hidden className="size-4" />,
                    <Plus key="p" aria-hidden className="size-4" />,
                    <Minus key="m" aria-hidden className="size-4" />,
                    <Layers key="l" aria-hidden className="size-4" />,
                  ].map((icon, i) => (
                    <button
                      key={i}
                      type="button"
                      aria-label={['3D', 'Сброс поворота', 'Приблизить', 'Отдалить', 'Слои'][i]}
                      className={cn(
                        'grid h-[38px] place-items-center text-ink-2 focus-ring hover:bg-hover hover:text-ink',
                        i > 0 && 'border-t border-sep',
                        i === 0 && 'bg-field text-blue',
                      )}
                    >
                      {icon}
                    </button>
                  ))}
                </GlassPanel>
                <div className="grid gap-2">
                  <ModeIcon mode="drone" chip />
                  <ModeIcon mode="car" chip />
                  <ModeIcon mode="helicopter" chip />
                </div>
                <div className="grid gap-2 text-[13px]">
                  <Chip tone="ok">Проходит</Chip>
                  <Chip tone="risk">Риск</Chip>
                  <Chip tone="fail">Потеряна</Chip>
                  <Chip tone="nodata">Мало данных</Chip>
                </div>
              </div>
            </Section>
          </div>

          <Section title="Поля">
            <div className="grid grid-cols-5 gap-4">
              {FIELD_STATES.map((s) => (
                <Forced key={s} state={s} className="content-start">
                  <Field
                    label="Общий вес"
                    hint={s === 'normal' ? '3 кг на единицу · 1 рейс при грузоподъёмности 30 кг' : undefined}
                    error={s === 'error' ? 'Вес должен быть больше нуля' : undefined}
                    disabled={s === 'disabled'}
                  >
                    <NumberField unit="кг" defaultValue={s === 'error' ? '0' : '6'} />
                  </Field>
                  <Field label="Тип груза" error={s === 'error' ? 'Укажите тип груза' : undefined} disabled={s === 'disabled'}>
                    <TextField defaultValue={s === 'error' ? '' : 'Датчики и комплектующие'} placeholder="Например, датчики" />
                  </Field>
                  <Field label="Дрон" error={s === 'error' ? 'Выберите дрон' : undefined} disabled={s === 'disabled'}>
                    <Select options={DRONES} value={s === 'error' ? undefined : drone} onValueChange={setDrone} />
                  </Field>
                </Forced>
              ))}
            </div>
          </Section>

          <div className="grid grid-cols-2 gap-4">
            <Section title="Переключатели и флажки">
              <div className="grid grid-cols-5 gap-3">
                {TOGGLE_STATES.map((s) => (
                  <Forced key={s} state={s} className="content-start gap-3">
                    <Switch
                      aria-label={`Переключатель — ${STATE_LABEL[s]}`}
                      checked={s === 'normal' ? sw : true}
                      onCheckedChange={setSw}
                      disabled={s === 'disabled'}
                      invalid={s === 'error'}
                    />
                    <Switch
                      aria-label={`Выключенный — ${STATE_LABEL[s]}`}
                      checked={false}
                      onCheckedChange={() => {}}
                      disabled={s === 'disabled'}
                    />
                    <Checkbox
                      label="Можно разделить"
                      checked={s === 'normal' ? chk : true}
                      onCheckedChange={setChk}
                      disabled={s === 'disabled'}
                      invalid={s === 'error'}
                    />
                    <Checkbox label="Выключен" checked={false} onCheckedChange={() => {}} disabled={s === 'disabled'} invalid={s === 'error'} />
                  </Forced>
                ))}
              </div>
              <Separator />
              <Switch label="Обратная загрузка" description="Забрать груз с площадки" checked={sw} onCheckedChange={setSw} />
            </Section>

            <Section title="Сегменты и Да · Нет · Неизвестно">
              {(['normal', 'hover', 'focus', 'error', 'disabled'] as const).map((s) => (
                <Forced key={s} state={s}>
                  <SegmentedControl
                    aria-label={`Погода — ${STATE_LABEL[s]}`}
                    value={seg}
                    onValueChange={setSeg}
                    disabled={s === 'disabled'}
                    invalid={s === 'error'}
                    options={[
                      { value: 'favorable', label: 'Благоприятная' },
                      { value: 'cautious', label: 'Осторожная' },
                      { value: 'adverse', label: 'Неблагопр.', ariaLabel: 'Неблагоприятная' },
                      { value: 'custom', label: 'Своя' },
                    ]}
                  />
                </Forced>
              ))}
              <TriState label="Зарядка на площадке" value={tri} onValueChange={setTri} aside={<ProvenanceTag kind="user_input" />} />
              <TriState label="Площадка посадки" value={null} onValueChange={setTri} />
              <TriState label="Отключено" value="unknown" onValueChange={setTri} disabled />
            </Section>
          </div>

          <div className="grid grid-cols-3 gap-4">
            <Section title="Статусы и происхождение">
              <div className="grid gap-2">
                <StatusChip status="pass" />
                <StatusChip status="fail" />
                <StatusChip status="insufficient_data" />
              </div>
              <div className="flex flex-wrap gap-2">
                <StatusChip status="pass" short />
                <StatusChip status="fail" short />
                <StatusChip status="insufficient_data" short />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <ProvenanceTag kind="verified" source="OSM" asOf="2026-12-05" note="Координаты точек и дороги OpenStreetMap" />
                <ProvenanceTag kind="synthetic" note="Модельное значение для демонстрации" />
                <ProvenanceTag kind="user_input" />
                <ProvenanceTag kind="unknown" />
                <SimulationTag />
              </div>
              <div data-force-focus className="flex items-center gap-2">
                <span className="type-hint">фокус:</span>
                <ProvenanceTag kind="synthetic" />
              </div>
              <Separator />
              <div className="flex flex-wrap items-center gap-3">
                <PriorityChip priority="emergency" />
                <PriorityChip priority="urgent" />
                <PriorityChip priority="routine" />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <RequestStateChip state="open" />
                <RequestStateChip state="assigned" />
                <RequestStateChip state="in_transit" />
                <RequestStateChip state="delivered" />
                <RequestStateChip state="cancelled" />
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <ClockTime at="2026-12-05T09:00:00+09:00" label="часы сценария" />
                <ClockTime at={null} label="часы сценария" />
              </div>
            </Section>

            <Section title="Числа: Stat">
              <Stat size="big" label="Потери от простоя" value={formatRub(280000)} provenance={<ProvenanceTag kind="synthetic" />} caption={`Дрон · 28 мин × ${formatRubPerMin(10000)}`} />
              <Stat label="Перевозка" value={formatRub(8115)} />
              <Stat label="Итого для автомобиля" value={null} />
              <dl className="grid gap-1">
                <Stat size="inline" label="Последняя позиция" value={<span className="type-mono">{formatCoords(60.40571, 111.76428)}</span>} />
                <Stat size="inline" label="Вес" value={formatMass(6)} provenance={<ProvenanceTag kind="user_input" />} />
                <Stat size="inline" label="Тариф" value={NO_DATA} />
              </dl>
            </Section>

            <Section title="Подсказка, тосты, загрузка">
              <div className="flex flex-wrap gap-2">
                <Tooltip content="Полный текст подсказки на плотном стекле">
                  <Button>Наведите или Tab</Button>
                </Tooltip>
                <Button onClick={() => toast({ title: 'Заявка сохранена' })}>Тост</Button>
                <Button onClick={() => toast({ title: 'Не удалось сохранить', description: 'Нет связи с сервером расчётов', tone: 'fail' })}>
                  Тост-ошибка
                </Button>
              </div>
              <div className="grid gap-2" aria-busy="true">
                <Skeleton className="h-10" />
                <SkeletonText lines={3} />
                <Skeleton className="h-16" rounded="card" />
              </div>
            </Section>
          </div>

          <div className="grid grid-cols-3 gap-4">
            <Section title="Карточки">
              <div role="radiogroup" aria-label="Вид транспорта" className="grid gap-2">
                {(['drone', 'car', 'helicopter'] as const).map((m) => (
                  <Card
                    key={m}
                    as="button"
                    type="button"
                    role="radio"
                    aria-checked={mode === m}
                    interactive
                    selected={mode === m}
                    onClick={() => setMode(m)}
                  >
                    <div className="flex items-center gap-2">
                      <ModeIcon mode={m} chip />
                      <span className="flex-1 font-semibold">{m === 'drone' ? 'Дрон' : m === 'car' ? 'Автомобиль' : 'Вертолёт'}</span>
                      <StatusChip status={m === 'helicopter' ? 'fail' : 'pass'} short />
                    </div>
                    <div className="flex gap-3.5 text-[13px] text-ink-2">
                      <span>
                        до площадки <b className="font-semibold text-ink">{formatDuration(1680)}</b>
                      </span>
                      <span>
                        перевозка <b className="font-semibold text-ink">{formatRub(8115)}</b>
                      </span>
                    </div>
                  </Card>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Forced state="hover">
                  <Card interactive>Наведение</Card>
                </Forced>
                <Forced state="focus">
                  <Card interactive as="button" type="button">
                    Фокус
                  </Card>
                </Forced>
                <Forced state="normal">
                  <Card tone="alert">
                    <span className="flex items-center justify-between">
                      <span className="type-section">Связь</span>
                      <Chip tone="fail">Потеряна</Chip>
                    </span>
                  </Card>
                </Forced>
                <Forced state="disabled">
                  <Card dimmed>Пересчёт…</Card>
                </Forced>
              </div>
            </Section>

            <Section title="Плашки и пустое состояние">
              <Banner tone="fail" title="Нет связи с сервером расчётов" action={<Button size="m">Повторить</Button>} role="alert" />
              <Banner tone="risk" title="Подложка карты недоступна.">
                Расчёты и координаты работают
              </Banner>
              <Banner tone="info">Выберите разные пункты отправления и назначения</Banner>
              <Banner tone="ok">Расчёт сохранён</Banner>
              <EmptyState title="Сохранённых заявок пока нет" action={<Button variant="primary">Новая заявка</Button>}>
                Создайте первую заявку.
              </EmptyState>
            </Section>

            <Section title="Вкладки и листы">
              <Tabs defaultValue="a">
                <TabsList aria-label="Пример вкладок">
                  <TabsTrigger value="a">Сравнение</TabsTrigger>
                  <TabsTrigger value="b">Расписание</TabsTrigger>
                  <TabsTrigger value="c" disabled>
                    Отключено
                  </TabsTrigger>
                </TabsList>
                <TabsContent value="a" className="pt-2 type-secondary text-ink-2">
                  Содержимое вкладки «Сравнение».
                </TabsContent>
                <TabsContent value="b" className="pt-2 type-secondary text-ink-2">
                  Содержимое вкладки «Расписание».
                </TabsContent>
              </Tabs>
              <Tabs defaultValue="a">
                <TabsList variant="segmented" aria-label="Сегментные вкладки">
                  <TabsTrigger value="a">Базовый</TabsTrigger>
                  <TabsTrigger value="b">Осторожный</TabsTrigger>
                </TabsList>
              </Tabs>
              <Button onClick={() => setSideOpen(true)}>Открыть боковой лист</Button>
            </Section>
          </div>

          <div className="grid grid-cols-[1fr_376px] gap-4">
            <GlassPanel density="strong" className="p-4">
              <DataTable
                caption="Сравнение доставки"
                captionHidden={false}
                columns={[
                  { key: 'm', header: 'Показатель', cell: (r: Row) => r.metric, rowHeader: true },
                  { key: 'd', header: 'Дрон', cell: (r: Row) => r.drone, align: 'right' },
                  { key: 'c', header: 'Автомобиль', cell: (r: Row) => r.car, align: 'right' },
                  { key: 'h', header: 'Вертолёт', cell: (r: Row) => r.heli, align: 'right' },
                ]}
                rows={ROWS}
                getRowKey={(r) => r.metric}
                isRowSelected={(r) => r.metric === 'Итого с простоем'}
              />
            </GlassPanel>
            {/* Устройство боковой панели */}
            <GlassPanel as="aside" aria-label="Пример панели" className="flex h-[300px] flex-col overflow-hidden">
              <PanelBody>
                <PanelHeader eyebrow="Планирование доставки" title="Датчики на «Северную»" aside={<ProvenanceTag kind="synthetic" />} />
                <SectionTitle hint="Забрать груз с площадки" aside={<Switch aria-label="Обратная загрузка" checked={sw} onCheckedChange={setSw} />}>
                  Обратная загрузка
                </SectionTitle>
                <Field label="Готов через">
                  <NumberField unit="мин от создания заявки" defaultValue="40" />
                </Field>
              </PanelBody>
              <PanelFooter>
                <Button variant="primary" size="l" block>
                  Рассчитать стоимость и доставку
                </Button>
                <TextButton>Сохранить черновик</TextButton>
              </PanelFooter>
            </GlassPanel>
          </div>

          <div className="h-[280px]">
            <Tabs defaultValue="compare" className="flex h-full flex-col justify-end">
              <BottomSheet
                title="Детали расчёта"
                open={sheetOpen}
                onOpenChange={setSheetOpen}
                bar={
                  <TabsList aria-label="Детали расчёта">
                    <TabsTrigger value="compare">Сравнение</TabsTrigger>
                    <TabsTrigger value="schedule">Расписание</TabsTrigger>
                    <TabsTrigger value="risks">Риски · 2</TabsTrigger>
                    <TabsTrigger value="assumptions">Допущения</TabsTrigger>
                  </TabsList>
                }
              >
                <TabsContent value="compare" className="type-secondary text-ink-2">
                  Нижний лист: до 60 % высоты свободной области.
                </TabsContent>
                <TabsContent value="schedule">Расписание</TabsContent>
                <TabsContent value="risks">Риски</TabsContent>
                <TabsContent value="assumptions">Допущения</TabsContent>
              </BottomSheet>
            </Tabs>
          </div>
        </div>
      </div>

      <SideSheet
        open={sideOpen}
        onOpenChange={setSideOpen}
        title="Тарифы и параметры транспорта"
        description="Изменённые значения получают метку «ввод»"
        footer={<Button variant="primary" block onClick={() => setSideOpen(false)}>Готово</Button>}
      >
        <Field label="Скорость дрона" labelAside={<ProvenanceTag kind="synthetic" />}>
          <NumberField unit="км/ч" defaultValue="60" />
        </Field>
        <Field label="Тариф, ₽/км" labelAside={<ProvenanceTag kind="user_input" />}>
          <NumberField unit="₽/км" defaultValue="35" />
        </Field>
      </SideSheet>
    </div>
  )
}

function Row4({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <span className="type-label">{label}</span>
      {children}
    </>
  )
}
