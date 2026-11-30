import os
import tempfile

from decouple import config

from .patterns import Singleton


class Users(metaclass=Singleton):
    def __init__(self):
        self.dan = {
            "token": config("WALLET_TOKEN_DAN_USER"),
            "name": "Daniele Falchetti",
            "username": config("USERNAME_DAN_USER"),
            "password": config("PASSWORD_DAN_USER"),
            "filepath": "dd",
        }
        self.ago = {
            "token": config("WALLET_TOKEN_AGO_USER", default=""),
            "name": "Agostina Dimaio",
            "username": config("USERNAME_AGO_USER"),
            "password": config("PASSWORD_AGO_USER"),
            "filepath": "ago",
        }

    def get_user_prop(self, user: str, key: str):
        dict_value = getattr(self, user, None)
        if dict_value:
            return dict_value.get(key, "Key not found")
        else:
            raise TypeError("User not found")


class Headers(metaclass=Singleton):
    def __init__(self):
        self.download_secret = {
            "key": "secret",
            "value": config("SECRET_HEADER_DOWNLOAD"),
        }

    def get_header_prop(self, group: str, key: str):
        dict_value = getattr(self, group, None)
        if dict_value:
            return dict_value.get(key, "Key not found")
        else:
            raise TypeError("Header not found")


class Folders(metaclass=Singleton):
    def __init__(self):
        default_output = os.path.join(os.getcwd(), "output")
        try:
            os.makedirs(default_output, exist_ok=True)
            output_path = default_output
        except OSError:
            output_path = os.path.join(tempfile.gettempdir(), "output")
            os.makedirs(output_path, exist_ok=True)
        self.output = {"value": output_path}

    def get_folder_prop(self, group: str, key: str):
        dict_value = getattr(self, group, None)
        if dict_value:
            return dict_value.get(key, "Key not found")
        else:
            raise TypeError("Folder not found")


enums_users = Users()
enums_folders = Folders()
enums_headers = Headers()
