"""The two Taiwanese conventions that turn up in every document tool here.

A 統一編號 is checked rather than trusted, because a misread digit on an
expense claim files the money against the wrong company, and the check digit
is what tells the difference between a typo and a real number.

民國 years are counted from 1911, so 一一五 is 2026. Documents write them as
seven digits with the year padded to three -- 1150618 -- and a receipt printed
in 民國 76 gives 0760221, which is why the padding cannot be stripped.
"""

ROC_EPOCH = 1911

# The 財政部 weights for the 統一編號 check digit, one per digit.
VAT_WEIGHTS = (1, 2, 1, 2, 1, 2, 4, 1)


def valid_vat(text):
    """Whether eight digits are a real 統一編號 or just eight digits."""
    if len(text) != 8 or not text.isdigit():
        return False
    total = 0
    for digit, weight in zip(map(int, text), VAT_WEIGHTS):
        product = digit * weight
        total += product // 10 + product % 10
    if total % 5 == 0:
        return True
    # A 7 in the seventh place gets a second chance: that digit's own product
    # is 14, and the rule lets either of its halves carry.
    return text[6] == "7" and (total + 1) % 5 == 0


def roc_date(text):
    """民國 YYYMMDD as an ISO date, or None if it is not one."""
    if len(str(text or "")) != 7 or not str(text).isdigit():
        return None
    text = str(text)
    year = int(text[:3]) + ROC_EPOCH
    month = int(text[3:5])
    day = int(text[5:])
    if not 1 <= month <= 12 or not 1 <= day <= 31:
        return None
    return f"{year:04d}-{month:02d}-{day:02d}"
