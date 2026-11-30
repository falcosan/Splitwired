import decouple

from .patterns import Singleton


class Config(metaclass=Singleton):
    def __init__(self):
        self.environment = decouple.config("ENVIRONMENT")


config = Config()
