import pytest
from metric_evidence import measurement
from test_research_tools import run


@pytest.mark.parametrize("text",[
    "The battery stores enough energy to power the station.",
    "The battery pack provides energy for a full day.",
    "Battery capacity was 75 Wh.",
    "The battery energy consumption was not measured in 2022.",
    "The battery energy consumption was 23 W.",
    "The battery supplied power, but the processor consumed 75 Wh.",
    "The battery and the fan consumed 4 Wh.",
    "The battery energy consumption was 3 Wh/km.",
    "The battery energy consumption was 12 Wh per cycle.",
    "The battery energy consumption was 12 Wh and 19 Wh respectively.",
    "The battery energy consumption was reduced by 12 Wh.",
    "The battery energy budget was 12 Wh.",
    "Battery A was tested, and the energy efficiency reached 95%.",
    "The battery energy consumption was 1,240 Wh.",
    "The battery energy consumption was 5 Wh ± 2 Wh.",
])
def test_missing_or_ambiguous_measurement(text):
    result=run("比较两篇论文的电池能耗",text,"No measurements were recorded.")[-1]
    assert result["status"]=="insufficient" and not result["findings"]


@pytest.mark.parametrize("q,text,value,unit",[
    ("比较电池能耗","The battery consumed 12.7 Wh during this trial.","12.7","Wh"),
    ("比较能耗","测试过程中能耗为27.5焦耳。","27.5","焦耳"),
    ("比较延迟","Inference latency was 15 ms.","15","ms"),
    ("显存是多少","Peak GPU memory usage was 24 GB.","24","GB"),
    ("验证集准确率","Validation set accuracy reached 85.4%.","85.4","%"),
    ("英法 BLEU","English-to-French BLEU score of 38.2.","38.2","BLEU"),
])
def test_bind(q,text,value,unit):
    m=measurement(q,text)
    assert m and (m["value"],m["unit"])==(value,unit)


def test_conflicting_units_are_not_ordered():
    result=run("比较电池能耗","Battery energy consumption was 12 mJ.","Battery energy consumption was 8 MJ.")[-1]
    group=result["comparison"][0]
    assert group["unit_mismatch"] and not group["numeric_difference"]
    assert measurement("能耗（Wh）","Energy consumption was 2 kWh.") is None
    assert measurement("准确率","Accuracy was 87 on 20 tests.") is None
    assert measurement("准确率","Accuracy was 0.9 percent.") is None
