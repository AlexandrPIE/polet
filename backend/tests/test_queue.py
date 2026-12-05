"""Очередь заявок, чистые функции (ARCHITECTURE §15.3, domain/queue.py)."""

from datetime import timedelta
import itertools
import random
from typing import Any

import pytest

from app.data.reference import load_request_seeds
from app.domain import queue
from app.domain.models import Provenance, Reference, Request, RequestState
from tests.conftest import SCENARIO_CLOCK

POINT_IDS = ["base", "pad-north", "pad-east", "pad-south", "pad-west", "pad-far", "pad-taiga"]


@pytest.fixture(scope="module")
def seeds(reference: Reference) -> list[Request]:
    """Заявки 101–104 из requests.json на часы 09:00+09:00."""
    out = []
    for s in load_request_seeds(reference):
        fields = s.to_create(SCENARIO_CLOCK)
        out.append(
            Request(
                id=s.id,
                version=1,
                **fields.model_dump(),
                created_at=s.at(SCENARIO_CLOCK, s.created_offset_min),
                state="open",
                plan_id=None,
                plan_direction=None,
                linked_forward_request_id=None,
                source_order_id=None,
                provenance=Provenance(kind="synthetic", source_id="polet-model", note="тест"),
                updated_at=SCENARIO_CLOCK,
            )
        )
    return out


def _with(r: Request, **update: Any) -> Request:
    return r.model_copy(update=update)


def _ids(items: list[Any]) -> list[int]:
    return [r.id for r in items]


def test_default_order_is_independent_of_creation_order(seeds: list[Request]) -> None:
    for perm in itertools.permutations(seeds):
        assert _ids(queue.sort_requests(perm)) == [101, 102, 104, 103]


def test_order_ignores_id_assignment(seeds: list[Request]) -> None:
    """Те же заявки, созданные в произвольном порядке (другие номера и моменты создания), — тот же порядок."""
    rng = random.Random(7)
    for _ in range(20):
        shuffled = seeds[:]
        rng.shuffle(shuffled)
        renumbered = [_with(r, id=500 + i) for i, r in enumerate(shuffled)]
        ordered_names = [r.cargo.name for r in queue.sort_requests(renumbered)]
        assert ordered_names == ["Датчик давления", "Пробы нефти", "Пробы пластовой воды", "Расходные материалы"]


def test_ties_by_created_at_then_id(seeds: list[Request]) -> None:
    base = seeds[2]  # плановая, срок 12:00
    a = _with(base, id=10, created_at=SCENARIO_CLOCK - timedelta(minutes=5))
    b = _with(base, id=11, created_at=SCENARIO_CLOCK - timedelta(minutes=30))
    c = _with(base, id=9, created_at=SCENARIO_CLOCK - timedelta(minutes=5))
    assert _ids(queue.sort_requests([a, b, c])) == [11, 9, 10]


def test_nearest_deadline_first_within_priority(seeds: list[Request]) -> None:
    r103 = next(r for r in seeds if r.id == 103)
    early = _with(r103, id=200, deadline_at=SCENARIO_CLOCK + timedelta(minutes=30))
    assert _ids(queue.sort_requests([r103, early])) == [200, 103]


def test_state_groups_come_before_priority(seeds: list[Request]) -> None:
    r101, r102, r103, r104 = (next(r for r in seeds if r.id == i) for i in (101, 102, 103, 104))
    items = [
        _with(r101, state="cancelled"),
        _with(r102, state="delivered"),
        _with(r103, state="assigned"),
        _with(r104, state="in_transit"),
        _with(r101, id=300),  # открытая
    ]
    assert _ids(queue.sort_requests(items)) == [300, 103, 104, 102, 101]


def test_filters(seeds: list[Request]) -> None:
    rows, _ = queue.build_queue(seeds, SCENARIO_CLOCK, POINT_IDS, point_id="pad-north")
    assert _ids(rows) == [101, 102]
    rows, _ = queue.build_queue(seeds, SCENARIO_CLOCK, POINT_IDS, priorities=["routine"])
    assert _ids(rows) == [104, 103]
    rows, _ = queue.build_queue(seeds, SCENARIO_CLOCK, POINT_IDS, point_id="base", priorities=["emergency", "urgent"])
    assert _ids(rows) == [101, 102]
    mixed = [_with(seeds[0], state="cancelled"), *seeds[1:]]
    assert _ids(queue.build_queue(mixed, SCENARIO_CLOCK, POINT_IDS)[0]) == [102, 104, 103]  # по умолчанию — открытые
    assert _ids(queue.build_queue(mixed, SCENARIO_CLOCK, POINT_IDS, states=["cancelled"])[0]) == [101]
    assert _ids(queue.build_queue(mixed, SCENARIO_CLOCK, POINT_IDS, states=["open", "cancelled"])[0]) == [102, 104, 103, 101]
    assert queue.build_queue(seeds, SCENARIO_CLOCK, POINT_IDS, point_id="pad-west")[0] == []


def test_open_count_by_point(seeds: list[Request]) -> None:
    _, counts = queue.build_queue(seeds, SCENARIO_CLOCK, POINT_IDS)
    assert counts == {"base": 4, "pad-north": 2, "pad-east": 0, "pad-south": 2, "pad-west": 0, "pad-far": 0, "pad-taiga": 0}
    # Считаются только показанные открытые заявки.
    _, counts = queue.build_queue(seeds, SCENARIO_CLOCK, POINT_IDS, point_id="pad-north")
    assert (counts["base"], counts["pad-north"], counts["pad-south"]) == (2, 2, 0)
    assigned = [_with(seeds[0], state="assigned"), *seeds[1:]]
    _, counts = queue.build_queue(assigned, SCENARIO_CLOCK, POINT_IDS, states=["open", "assigned"])
    assert counts["pad-north"] == 1


def test_deadline_delta_by_scenario_clock(seeds: list[Request]) -> None:
    r101 = next(r for r in seeds if r.id == 101)
    assert queue.deadline_delta_s(r101, SCENARIO_CLOCK) == 45 * 60
    later = SCENARIO_CLOCK + timedelta(hours=1)
    assert queue.deadline_delta_s(r101, later) == -15 * 60  # «Просрочена на 15 мин»
    assert queue.deadline_delta_s(_with(r101, state="assigned"), later) == -15 * 60
    for state in ("in_transit", "delivered", "cancelled"):
        assert queue.deadline_delta_s(_with(r101, state=state), later) is None
    row = queue.to_row(r101, SCENARIO_CLOCK)
    assert row.deadline_delta_s == 2700 and row.id == 101


@pytest.mark.parametrize(
    ("current", "target", "allowed"),
    [
        ("open", "assigned", True),
        ("open", "cancelled", True),
        ("assigned", "in_transit", True),
        ("assigned", "open", True),
        ("in_transit", "delivered", True),
        ("open", "in_transit", False),
        ("open", "delivered", False),
        ("assigned", "cancelled", False),
        ("in_transit", "open", False),
        ("delivered", "open", False),
        ("cancelled", "open", False),
        ("cancelled", "assigned", False),
    ],
)
def test_transitions(current: RequestState, target: RequestState, allowed: bool) -> None:
    assert queue.can_transition(current, target) is allowed


def test_only_open_is_editable(seeds: list[Request]) -> None:
    states: list[RequestState] = ["open", "assigned", "in_transit", "delivered", "cancelled"]
    assert [queue.is_editable(_with(seeds[0], state=s)) for s in states] == [True, False, False, False, False]

