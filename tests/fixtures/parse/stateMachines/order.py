from transitions import Machine
from transitions.extensions import HierarchicalMachine

STATES = ['draft', 'review']
SOURCE = 'new'


def make_transition():
    return ['noop', 'new', 'new']


class Order:
    def __init__(self):
        self.machine = Machine(
            model=self,
            states=['new', 'paid', {'name': 'shipped', 'on_enter': 'notify'}, 'cancelled'],
            initial='new',
            transitions=[
                ['pay', 'new', 'paid'],
                ['ship', 'paid', 'shipped'],
                ['cancel', '*', 'cancelled'],
                {'trigger': 'refund', 'source': ['paid', 'shipped'], 'dest': 'cancelled'},
                {'trigger': 'touch', 'source': 'paid', 'dest': None},
                {'trigger': 'retry', 'source': 'new', 'dest': '='},
                make_transition(),
                ['archive', SOURCE, 'cancelled'],
            ],
        )


doc_machine = HierarchicalMachine(states=STATES, initial='draft', name='Document', transitions=[
    dict(trigger='submit', source='draft', dest='review'),
])

switch = Machine(None, ['off', 'on'], 'off', [['toggle', 'off', 'on'], ['toggle', 'on', 'off']])
