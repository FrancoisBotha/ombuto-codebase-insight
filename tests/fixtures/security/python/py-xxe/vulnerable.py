# Fixture for py-xxe. Never executed.
import xml.etree.ElementTree as ET
import xml.sax
from lxml import etree
from xml.dom import minidom
from flask import request


def upload():
    return ET.fromstring(request.data)  # expect-match


def load(path):
    return etree.parse(path)  # expect-match


def dom(text):
    doc = minidom.parseString(text)  # expect-match
    xml.sax.parseString(text, None)  # expect-match
    return doc
