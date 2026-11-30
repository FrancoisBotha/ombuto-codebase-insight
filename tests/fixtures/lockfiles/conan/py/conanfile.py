from conan import ConanFile
from conan.tools.cmake import cmake_layout


class AppRecipe(ConanFile):
    settings = "os", "compiler", "build_type", "arch"
    generators = "CMakeDeps", "CMakeToolchain"
    requires = (
        "zlib/1.3.1",
        "spdlog/1.13.0",  # brings fmt
    )
    tool_requires = "ninja/1.11.1"

    def requirements(self):
        self.requires("nlohmann_json/3.11.3")
        # self.requires("openssl/3.2.1")
        self.requires(f"boost/{self.version}")  # not a literal

    def build_requirements(self):
        self.test_requires('catch2/3.5.2')

    def layout(self):
        cmake_layout(self)
