# Fixture for py-yaml-load. Never executed.
import yaml


def read(text):
    return yaml.load(text)  # expect-match


def read_with_loader(stream):
    return yaml.load(stream, Loader=yaml.Loader)  # expect-match


def read_unsafe(s):
    return yaml.unsafe_load(s)  # expect-match
