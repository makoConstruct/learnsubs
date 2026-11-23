"""Chinese's two scripts: the converter between them, OpenCC 1.4.2 (PyPI `OpenCC`, the official package)."""
import unittest
from importlib.metadata import version

from opencc import OpenCC


class Package(unittest.TestCase):
    def test_the_converter_is_opencc_1_4_2(self):
        self.assertEqual(version("OpenCC"), "1.4.2")

    def test_t2s_and_s2tw_keep_length(self):
        for config, text in (("t2s", "這個世界最令人難受的是「窮」"), ("s2tw", "这个世界最令人难受的是“穷”"),
                             ("t2s", "嗰個人喺邊度"), ("s2tw", "头发 发现 面条 里面")):
            self.assertEqual(len(OpenCC(config).convert(text)), len(text), (config, text))

    def test_mandarin_t2s_is_what_the_old_package_gave(self):
        # 3,583 film lines gave identical output under both packages (e4-conversion); these are the pipeline's own cases
        self.assertEqual(OpenCC("t2s").convert("陸光這什麼情況啊"), "陆光这什么情况啊")
        self.assertEqual(OpenCC("t2s").convert("跟著我"), "跟著我")  # t2s leaves 著: han.to_hans handles it


if __name__ == "__main__":
    unittest.main()
