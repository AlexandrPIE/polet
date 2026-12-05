"""Зависимости маршрутов: настройки и справочники, загруженные при старте (``app.state``)."""

from typing import Annotated

from fastapi import Depends, Request

from app.config import Settings
from app.domain.models import Reference


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_reference(request: Request) -> Reference:
    return request.app.state.reference


SettingsDep = Annotated[Settings, Depends(get_settings)]
ReferenceDep = Annotated[Reference, Depends(get_reference)]
