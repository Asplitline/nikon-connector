//! 等着用链路的任务，按界面的着急程度排。

use std::collections::BTreeMap;

use crate::{ReadPriority, camera::Camera, error::Failure};

/// 四档优先级，前面的先做。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Tier {
    /// 界面正在等的。
    Urgent,
    /// 列表、缩略图，和写回之前要对的星级。
    List,
    /// 下载，和顺带读的参数、星级、文件信息。
    Background,
    /// 猜用户接下来会要的，别的都做完了才轮到。
    Idle,
}

impl From<ReadPriority> for Tier {
    fn from(priority: ReadPriority) -> Self {
        match priority {
            ReadPriority::High => Self::List,
            ReadPriority::Low => Self::Background,
        }
    }
}

/// 同一档里的先后。
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Order {
    /// 先来先做。
    Fifo,
    /// 后来先做：快速滑动时先出眼前的图。
    Lifo,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum Kind {
    Thumb,
    Preview,
    /// 带着句柄：双卡的两份标识一样、大小可能不同，不能当成同一个请求。
    Full(u32),
    /// 和 `Full` 是同一张图，只是用来存相册，在后台取。
    Extract,
    Info,
    Download,
}

/// 任务跟着什么走。
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Scope {
    Camera,
    /// 按句柄做的，换了卡就作废。
    Card,
}

/// 能合并、能取消的任务的名字。
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct Key {
    pub kind: Kind,
    pub id: String,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Step {
    Done,
    /// 让别的任务先走，之后再接着做。
    More,
}

/// 一个任务，做一小段就要让一次。
pub(crate) trait Job: Send {
    fn step(&mut self, camera: &mut Camera) -> Step;
    /// 不做了，把原因告诉等着的人。
    fn fail(self: Box<Self>, failure: Failure);
}

pub(crate) struct Entry {
    pub tier: Tier,
    pub order: Order,
    pub scope: Scope,
    pub key: Option<Key>,
    pub job: Box<dyn Job>,
    /// 排队的号；让出后带着原来的号回来，所以下载是一个一个做完的。
    ticket: Option<u64>,
}

impl Entry {
    pub(crate) fn new(
        tier: Tier,
        order: Order,
        scope: Scope,
        key: Option<Key>,
        job: Box<dyn Job>,
    ) -> Self {
        Self {
            tier,
            order,
            scope,
            key,
            job,
            ticket: None,
        }
    }
}

#[derive(Default)]
struct Lanes {
    fifo: BTreeMap<u64, Entry>,
    lifo: BTreeMap<u64, Entry>,
    /// 两边都有活时轮流做，谁也不会饿着。
    lifo_next: bool,
}

impl Lanes {
    fn lane(&mut self, order: Order) -> &mut BTreeMap<u64, Entry> {
        match order {
            Order::Fifo => &mut self.fifo,
            Order::Lifo => &mut self.lifo,
        }
    }

    fn pop(&mut self) -> Option<Entry> {
        let lifo = !self.lifo.is_empty() && (self.lifo_next || self.fifo.is_empty());
        self.lifo_next = !lifo;
        let (_, entry) = if lifo {
            self.lifo.pop_last()?
        } else {
            self.fifo.pop_first()?
        };
        Some(entry)
    }

    fn take(&mut self, key: &Key) -> Option<Entry> {
        [Order::Fifo, Order::Lifo].into_iter().find_map(|order| {
            let lane = self.lane(order);
            let ticket = *lane
                .iter()
                .find(|(_, entry)| entry.key.as_ref() == Some(key))?
                .0;
            lane.remove(&ticket)
        })
    }
}

#[derive(Default)]
pub(crate) struct Queue {
    tiers: [Lanes; 4],
    next_ticket: u64,
}

impl Queue {
    pub(crate) fn push(&mut self, mut entry: Entry) {
        let ticket = entry.ticket.unwrap_or(self.next_ticket);
        self.next_ticket = self.next_ticket.max(ticket + 1);
        entry.ticket = Some(ticket);
        self.tiers[entry.tier as usize]
            .lane(entry.order)
            .insert(ticket, entry);
    }

    pub(crate) fn pop(&mut self, tier: Tier) -> Option<Entry> {
        self.tiers[tier as usize].pop()
    }

    /// 取出排着队的 `key`。
    pub(crate) fn take(&mut self, key: &Key) -> Option<Entry> {
        self.tiers.iter_mut().find_map(|lanes| lanes.take(key))
    }

    /// 取出排着队、还没有人急着要的 `key`。
    pub(crate) fn take_idle(&mut self, key: &Key) -> Option<Entry> {
        self.tiers[Tier::Idle as usize].take(key)
    }

    /// 又有人要同一张图：当作刚来的，排到前面；这次要得更急的，换到更急的那一档。
    pub(crate) fn renew(&mut self, key: &Key, tier: Tier) {
        if let Some(mut entry) = self.take(key) {
            entry.tier = entry.tier.min(tier);
            if entry.order == Order::Lifo {
                entry.ticket = None;
            }
            self.push(entry);
        }
    }

    pub(crate) fn drain(&mut self) -> Vec<Entry> {
        self.drain_if(|_| true)
    }

    /// 取出所有按句柄做的任务。
    pub(crate) fn drain_card(&mut self) -> Vec<Entry> {
        self.drain_if(|entry| entry.scope == Scope::Card)
    }

    fn drain_if(&mut self, wanted: fn(&Entry) -> bool) -> Vec<Entry> {
        self.tiers
            .iter_mut()
            .flat_map(|lanes| [&mut lanes.fifo, &mut lanes.lifo])
            .flat_map(|lane| lane.extract_if(.., |_, entry| wanted(entry)))
            .map(|(_, entry)| entry)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Idle;

    impl Job for Idle {
        fn step(&mut self, _: &mut Camera) -> Step {
            Step::Done
        }
        fn fail(self: Box<Self>, _: Failure) {}
    }

    fn key(id: &str) -> Key {
        Key {
            kind: Kind::Thumb,
            id: id.into(),
        }
    }

    fn put(queue: &mut Queue, tier: Tier, order: Order, id: &str) {
        let entry = Entry::new(tier, order, Scope::Card, Some(key(id)), Box::new(Idle));
        queue.push(entry);
    }

    fn order_of(queue: &mut Queue) -> Vec<String> {
        let mut out = Vec::new();
        for tier in [Tier::Urgent, Tier::List, Tier::Background, Tier::Idle] {
            while let Some(entry) = queue.pop(tier) {
                out.push(entry.key.unwrap().id);
            }
        }
        out
    }

    #[test]
    fn newest_thumbnails_first_and_lists_share_the_line() {
        let mut queue = Queue::default();
        for id in ["t1", "t2", "t3"] {
            put(&mut queue, Tier::List, Order::Lifo, id);
        }
        for id in ["d1", "d2"] {
            put(&mut queue, Tier::Background, Order::Fifo, id);
        }
        put(&mut queue, Tier::List, Order::Fifo, "list");
        put(&mut queue, Tier::Urgent, Order::Lifo, "preview");
        // 又滑回 t1。
        queue.renew(&key("t1"), Tier::List);
        assert_eq!(
            order_of(&mut queue),
            ["preview", "list", "t1", "t3", "t2", "d1", "d2"]
        );
    }

    #[test]
    fn a_guess_goes_last_until_someone_really_wants_it() {
        let mut queue = Queue::default();
        put(&mut queue, Tier::Idle, Order::Lifo, "guess");
        put(&mut queue, Tier::Idle, Order::Lifo, "wanted");
        put(&mut queue, Tier::Background, Order::Fifo, "download");
        put(&mut queue, Tier::Urgent, Order::Lifo, "preview");
        queue.renew(&key("wanted"), Tier::Urgent);
        // 又来猜一次，不能把它拉回最后。
        queue.renew(&key("wanted"), Tier::Idle);
        assert!(queue.take_idle(&key("wanted")).is_none());
        assert_eq!(
            order_of(&mut queue),
            ["wanted", "preview", "download", "guess"]
        );
    }

    #[test]
    fn a_job_that_yields_keeps_its_place() {
        let mut queue = Queue::default();
        put(&mut queue, Tier::Background, Order::Fifo, "d1");
        put(&mut queue, Tier::Background, Order::Fifo, "d2");
        let first = queue.pop(Tier::Background).unwrap();
        queue.push(first);
        assert_eq!(order_of(&mut queue), ["d1", "d2"]);

        put(&mut queue, Tier::Background, Order::Fifo, "d3");
        assert!(queue.take(&key("d3")).is_some());
        assert!(queue.take(&key("d3")).is_none());
    }
}
