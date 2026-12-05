"""Расчётное ядро, формула 1.0.0 (ARCHITECTURE §7). Реализация — задача T1A."""

from app.domain.models import CalculationResult, ResolvedParams

FORMULA_VERSION = "1.0.0"


def calculate(resolved: ResolvedParams) -> CalculationResult:
    """Чистая функция: разрешённые параметры → результат по трём видам транспорта."""
    raise NotImplementedError("Расчётное ядро ещё не реализовано (задача T1A)")
